//! `roll_part`: buy back part of a repo and roll the rest, in one transaction.
use super::signed::{Spiko, LOT};
use super::*;
use proptest::prelude::*;
use proptest::test_runner::{Config, RngAlgorithm, TestRng, TestRunner};
use soroban_sdk::{
    testutils::{MockAuth, MockAuthInvoke},
    IntoVal,
};
use std::{cell::RefCell, collections::BTreeMap};

const DAY: u64 = 86_400;

fn seeded(cases: u32) -> TestRunner {
    let config = Config {
        cases,
        failure_persistence: None,
        ..Config::default()
    };
    // Fixed seed, so the coverage asserts cannot fail by luck.
    TestRunner::new_with_rng(config, TestRng::from_seed(RngAlgorithm::ChaCha, &[1; 32]))
}

/// Calls `roll_part` and checks every movement against the state before it.
fn checked(w: &World, shares: &TokenClient, id: u64, offer: u64, back: i128, max_pay: i128) -> bool {
    let c = w.client();
    let (r, o) = (c.repo(&id), c.offer(&offer));
    let same = o.lender == r.lender;
    let state = || {
        [
            shares.balance(&r.seller),
            shares.balance(&r.lender),
            shares.balance(&o.lender),
            w.cash_token().balance(&r.seller),
            c.credit(&r.lender),
            c.credit(&o.lender),
            w.desk_cash(),
        ]
    };
    let before = state();
    let next = match c.try_roll_part(&id, &offer, &back, &max_pay) {
        Ok(next) => c.repo(&next.unwrap()),
        Err(_) => {
            assert_eq!((state(), c.repo(&id), c.offer(&offer)), (before, r, o));
            return false;
        }
    };
    let [seller, old, new, cash, credit, _, desk] = before;
    let [seller2, old2, new2, cash2, credit2, _, desk2] = state();

    // Shares returned plus shares rolled are the shares sold.
    assert_eq!((seller2 - seller) + next.units, r.units);
    assert_eq!(old - old2, if same { back } else { r.units });
    assert_eq!(new2 - new, if same { -back } else { next.units });

    // Rounding is never for the caller: at least the exact interest is owed, and at
    // most the exact price is paid for the shares that are rolled.
    let owed = expected_owed(r.cash, r.rate_bps as i128, (w.now() - r.opened_at) as i128);
    let billed = (w.now() - r.opened_at).max(DAY) as i128;
    assert!((owed - r.cash) * YEAR >= r.cash * r.rate_bps as i128 * billed);
    assert!(next.cash * U <= next.units * o.price);
    assert_eq!(cash2 - cash, next.cash - owed, "net cash");
    assert!(next.cash + max_pay >= owed);

    let emptied = o.units_left == next.units;
    let dust = if emptied { o.cash_left + o.bond_left - next.cash - next.bond } else { 0 };
    assert_eq!(credit2 - credit, owed + r.bond + if same { dust } else { 0 });
    // The rolled cash stays in the desk as credit; the offer's bond was already there.
    assert_eq!(desk2 - desk, owed - next.cash);

    assert_eq!(c.repo(&id).status, RepoStatus::Rolled);
    assert_eq!((next.status, next.opened_at), (RepoStatus::Open, w.now()));
    assert_eq!((&next.seller, &next.lender, next.rate_bps), (&r.seller, &o.lender, o.rate_bps));
    assert_eq!(next.matures_at, w.now() + o.term_secs);
    true
}

/// A repo of 1,000 shares one day in, and a second lender's offer at 1.00.
fn classic() -> (World, Address, Address, Address, u64, u64) {
    let w = World::new();
    let (old, seller, id) = w.repo();
    let new = w.holder(10_000 * U, 0);
    w.set_time(START + DAY);
    let offer = w.post(&new, U, 1_000 * U);
    // enough to buy most of the repo back
    StellarAssetClient::new(&w.env, &w.cash).mint(&seller, &(2_000 * U));
    (w, old, new, seller, id, offer)
}

#[test]
fn part_comes_back_and_the_rest_moves_to_a_new_lender() {
    let (w, old, new, seller, id, offer) = classic();
    let c = w.client();
    let owed = c.owed(&id);
    let short = owed - 600 * U;
    let try_with = |max: i128| code(c.try_roll_part(&id, &offer, &(400 * U), &max));
    assert_eq!(try_with(short - 1), Error::MaxPayExceeded);
    assert_eq!(try_with(-1), Error::MaxPayExceeded);
    assert!(checked(&w, &w.share_token(), id, offer, 400 * U, short + 3 * U));
    assert_eq!(w.share_token().balance(&seller), 400 * U);
    assert_eq!((w.share_token().balance(&old), w.share_token().balance(&new)), (0, 600 * U));
    assert_eq!(c.credit(&old), owed + BOND);
    assert_eq!(code(c.try_roll_part(&id, &offer, &U, &(1_000 * U))), Error::RepoNotOpen);
    w.assert_no_shares_in_desk();
    // The new repo ends like any other.
    let due = c.owed(&2);
    assert_eq!(c.repurchase(&2, &due), RepoStatus::Repurchased);
    assert_eq!(w.share_token().balance(&seller), 1_000 * U);
}

#[test]
fn the_same_lender_can_take_the_rest_at_other_terms() {
    let (w, old, _, seller, id, _) = classic();
    let c = w.client();
    let offer = w.post(&old, U + U / 100, 1_000 * U);
    assert!(checked(&w, &w.share_token(), id, offer, 250 * U, 1_000 * U));
    assert_eq!(w.share_token().balance(&old), 750 * U);
    // Frozen after the roll: the new repo is as safe as a fresh one.
    w.share_admin().set_authorized(&old, &false);
    let cash = w.cash_token().balance(&seller);
    assert_eq!(c.repurchase(&2, &c.owed(&2)), RepoStatus::FailedDelivery);
    assert_eq!(w.cash_token().balance(&seller), cash + c.repo(&2).bond);
}

#[test]
fn a_surplus_is_paid_out_and_nothing_is_pulled() {
    let (w, _, new, _, id, _) = classic();
    let offer = w.post(&new, 2 * U, 1_000 * U);
    // the surplus must not hide a negative payment
    assert_eq!(code(w.client().try_roll_part(&id, &offer, &(100 * U), &-1)), Error::MaxPayExceeded);
    assert!(checked(&w, &w.share_token(), id, offer, 100 * U, 0));
}

#[test]
fn guards() {
    let (w, old, new, seller, id, offer) = classic();
    let c = w.client();
    let max = 1_500 * U;
    let part = |o: u64, back: i128| code(c.try_roll_part(&id, &o, &back, &max));
    assert_eq!(code(c.try_roll_part(&99, &offer, &U, &max)), Error::RepoNotFound);
    assert_eq!(part(99, U), Error::OfferNotFound);
    for back in [-1, 1_000 * U, 1_001 * U] {
        assert_eq!(part(offer, back), Error::InvalidUnits);
    }
    // One raw unit rolled is worth no bond.
    let any = c.post_offer(&new, &w.share, &U, &500, &WEEK, &3600, &200, &1, &U, &(w.now() + 100));
    assert_eq!(part(any, 1_000 * U - 1), Error::TooSmall);
    assert_eq!(part(offer, 1_000 * U - 1), Error::BelowMinUnits);
    assert_eq!(part(any, U), Error::InsufficientUnits);
    let own = w.post(&seller, U, 1_000 * U);
    assert_eq!(part(own, U), Error::BadParty);

    let other = w.env.register_stellar_asset_contract_v2(Address::generate(&w.env));
    w.open_trustline(&new, &other.asset(), AUTHORIZED);
    let wrong = c.post_offer(
        &new, &other.address(), &U, &500, &WEEK, &3600, &200, &U, &(1_000 * U), &(w.now() + 100),
    );
    assert_eq!(part(wrong, U), Error::AssetMismatch);

    w.share_admin().set_authorized(&seller, &false);
    // also when no share comes back, or the new repo could not be bought back
    assert_eq!(part(offer, U), Error::SellerCannotReceive);
    assert_eq!(part(offer, 0), Error::SellerCannotReceive);
    w.share_admin().set_authorized(&seller, &true);
    w.set_limit(&seller, &w.share_asset, U as i64 - 1);
    assert_eq!(part(offer, U), Error::ShareTransferFailed);
    w.set_limit(&seller, &w.share_asset, BIG);

    w.share_admin().set_authorized(&old, &false);
    assert_eq!(part(offer, U), Error::LenderFault);
    w.share_admin().set_authorized(&old, &true);
    w.set_liabilities(&old, &w.share_asset, 0, 1);
    assert_eq!(part(offer, U), Error::ShareTransferFailed);
    w.set_liabilities(&old, &w.share_asset, 0, 0);

    // A new lender who already withdrew its allowance would owe the bond at once.
    w.share_token().approve(&new, &w.desk, &(998 * U), &10_000);
    assert_eq!(part(offer, U), Error::LenderFault);
    w.share_token().approve(&new, &w.desk, &(999 * U), &10_000);

    let grace_end = c.repo(&id).grace_ends_at;
    w.set_time(grace_end + 1);
    assert_eq!(part(offer, U), Error::GraceExpired);
    w.set_time(grace_end);
    let late = w.post(&new, U, 1_000 * U);
    assert!(checked(&w, &w.share_token(), id, late, U, max));
}

/// Spiko's token: a repo of 1,000 shares one day in, and an offer by the same or a
/// second lender.
fn spiko(same: bool) -> (Spiko, Address, Address, u64, u64) {
    let s = Spiko::new();
    let (lender, seller, id) = s.repo();
    let next = if same { lender.clone() } else { s.holder(10_000 * U, 0) };
    s.w.set_time(START + DAY);
    let offer = s.post(&next, LOT);
    StellarAssetClient::new(&s.w.env, &s.w.cash).mint(&seller, &(2_000 * U));
    (s, lender, seller, id, offer)
}

#[test]
fn a_token_without_allowance_rolls_in_part_or_whole() {
    for same in [true, false] {
        for back in [0, 1, LOT / 4, LOT - 1_000_000] {
            let (s, _, seller, id, offer) = spiko(same);
            assert!(checked(&s.w, &s.shares(), id, offer, back, 2_000 * U));
            assert_eq!(s.shares().balance(&s.w.desk), 0);
            // The new repo returns the rest in the usual two steps.
            let c = s.w.client();
            c.request_return(&2, &c.owed(&2));
            c.deliver(&2);
            assert_eq!(s.shares().balance(&seller), LOT + 1);
        }
    }
}

#[test]
fn spiko_guards() {
    let (s, lender, seller, id, offer) = spiko(true);
    let c = s.w.client();
    let max = 1_500 * U;
    let sink = s.holder(0, 0);
    // With its spare unit gone the seller could never claim a failed delivery.
    s.shares().transfer(&seller, &sink, &1);
    assert_eq!(code(c.try_roll_part(&id, &offer, &0, &max)), Error::KeepOneUnit);
    s.shares().transfer(&lender, &sink, &1);
    assert_eq!(code(c.try_roll_part(&id, &offer, &5, &max)), Error::LenderFault);
    s.shares().transfer(&sink, &lender, &1);
    s.shares().transfer(&sink, &seller, &1);
    // Off the allowlist, the token itself refuses.
    s.allow(&seller, false);
    assert!(!checked(&s.w, &s.shares(), id, offer, 5, max));
    // also when nothing comes back: the new lender could never deliver
    assert!(!checked(&s.w, &s.shares(), id, offer, 0, max));
    s.allow(&seller, true);
    c.request_return(&id, &c.owed(&id));
    assert_eq!(code(c.try_roll_part(&id, &offer, &5, &max)), Error::RepoNotOpen);
}

/// Contract wallets, so each signature can be given or left out.
#[test]
fn the_seller_signs_and_without_allowance_the_old_lender_too() {
    for signed in [true, false] {
        let s = Spiko::new();
        let w = &s.w;
        let env = &w.env;
        let token = if signed { s.token.clone() } else { w.share.clone() };
        let units = if signed { LOT } else { 1_000 * U };
        let [lender, seller, new] = [0; 3].map(|_| {
            let a = Address::generate(env);
            s.allow(&a, true);
            w.share_admin().set_authorized(&a, &true);
            StellarAssetClient::new(env, &w.cash).mint(&a, &(10_000 * U));
            a
        });
        w.share_admin().mint(&seller, &(1_000 * U));
        let donor = s.holder(0, LOT + 1);
        s.shares().transfer(&donor, &seller, &(LOT + 1));
        let post = |who: &Address| if signed { s.post(who, units) } else { w.post(who, U, units) };
        let c = w.client();
        let id = c.sell(&seller, &post(&lender), &units, &seller);
        let offer = post(&new);
        let (back, max) = (units / 4, 2_000 * U);
        let args: soroban_sdk::Vec<soroban_sdk::Val> = (id, offer, back, max).into_val(env);
        let pull = [MockAuthInvoke {
            contract: &w.cash,
            fn_name: "transfer",
            args: (seller.clone(), w.desk.clone(), max).into_val(env),
            sub_invokes: &[],
        }];
        let moves = [(&seller, back), (&new, units - back)].map(|(to, n)| MockAuthInvoke {
            contract: &token,
            fn_name: "transfer",
            args: (lender.clone(), to.clone(), n).into_val(env),
            sub_invokes: &[],
        });
        let call = |sub| MockAuthInvoke {
            contract: &w.desk,
            fn_name: "roll_part",
            args: args.clone(),
            sub_invokes: sub,
        };
        let (by_seller, by_lender) = (call(&pull), call(&moves));
        let seller_signs = MockAuth { address: &seller, invoke: &by_seller };
        let lender_signs = MockAuth { address: &lender, invoke: &by_lender };
        env.mock_auths(&[lender_signs.clone()]);
        assert!(c.try_roll_part(&id, &offer, &back, &max).is_err(), "no seller");
        env.mock_auths(&[seller_signs.clone()]);
        let alone = c.try_roll_part(&id, &offer, &back, &max);
        assert_eq!(alone.is_ok(), !signed, "seller alone");
        if signed {
            env.mock_auths(&[seller_signs, lender_signs]);
            c.roll_part(&id, &offer, &back, &max);
        }
        assert_eq!(c.repo(&id).status, RepoStatus::Rolled);
    }
}

#[derive(Clone, Debug)]
struct Case {
    signed: bool,
    same: bool,
    units: i128,
    back: i128,
    prices: (i128, i128),
    rates: (u32, u32),
    bond_bps: u32,
    spare: i128,
    elapsed: u64,
}

fn case() -> impl Strategy<Value = Case> {
    (
        (any::<bool>(), any::<bool>()),
        prop_oneof![1 => 1i128..20_000, 4 => 1i128..(5_000 * U)],
        0u32..10_100,
        (1i128..(3 * U), 1i128..(3 * U)),
        (0u32..=10_000, 0u32..=10_000),
        1u32..=5_000,
        prop_oneof![Just(0i128), 1i128..1_000_000],
        0u64..=(8 * DAY),
    )
        .prop_map(|((signed, same), units, part, prices, rates, bond_bps, spare, elapsed)| Case {
            signed,
            same,
            units,
            back: units * part as i128 / 10_000,
            prices,
            rates,
            bond_bps,
            spare,
            elapsed,
        })
}

/// Plays one case up to an open repo and a second offer, then ends it in one call or
/// in separate ones. Returns every balance and both records, or None if it failed.
fn play(k: &Case, one_call: bool) -> Option<std::string::String> {
    let s = Spiko::new();
    let w = &s.w;
    let c = w.client();
    let rich = 1_000_000 * U;
    let person = |shares: i128| {
        let who = s.holder(rich, if k.signed { shares } else { 0 });
        if !k.signed && shares > 0 {
            w.share_admin().mint(&who, &shares);
        }
        who
    };
    let (old, new, seller) = (person(0), person(0), person(k.units + 1));
    let next = if k.same { &old } else { &new };
    let token = if k.signed { &s.token } else { &w.share };
    let post = |who: &Address, price: i128, rate_bps: u32, units: i128| {
        let terms = Terms {
            price,
            rate_bps,
            term_secs: WEEK,
            grace_secs: DAY,
            bond_bps: k.bond_bps,
            min_units: 1,
            units,
            expires_at: w.now() + DAY,
        };
        let posted = if k.signed {
            c.try_post_signed_offer(who, token, &DAY, &terms)
        } else {
            let t = terms;
            c.try_post_offer(
                who, token, &t.price, &t.rate_bps, &t.term_secs, &t.grace_secs, &t.bond_bps,
                &t.min_units, &t.units, &t.expires_at,
            )
        };
        posted.ok().map(|id| id.unwrap())
    };
    let first = post(&old, k.prices.0, k.rates.0, k.units)?;
    let id = c.sell(&seller, &first, &k.units, &seller);
    w.set_time(w.now() + k.elapsed);
    let rest = k.units - k.back;
    let offer = post(next, k.prices.1, k.rates.1, rest.max(1) + k.spare)?;
    if one_call {
        c.try_roll_part(&id, &offer, &k.back, &(rich / 2)).ok()?.unwrap();
    } else {
        if k.signed {
            c.request_return(&id, &c.owed(&id));
            c.deliver(&id);
        } else {
            c.repurchase(&id, &c.owed(&id));
        }
        if k.back >= k.units {
            return None;
        }
        c.try_sell(&seller, &offer, &rest, &seller).ok()?.unwrap();
    }
    let shares = TokenClient::new(&w.env, token);
    let held = [&old, &new, &seller, &w.desk].map(|a| {
        (shares.balance(a), w.cash_token().balance(a), c.credit(a))
    });
    // Addresses are generated in the same order in both worlds.
    Some(std::format!("{:?} {:?} {:?}", held, c.offer(&offer), c.repo(&2)))
}

/// One call must leave everybody exactly where buying all of it back and selling the
/// rest leaves them. That path is the deployed desk's own.
#[test]
fn one_call_equals_buying_back_and_selling_the_rest() {
    let seen = RefCell::new(BTreeMap::new());
    seeded(400)
        .run(&case(), |k| {
            let (one, two) = (play(&k, true), play(&k, false));
            assert_eq!(one, two, "{:?}", k);
            *seen.borrow_mut().entry((k.signed, k.same, one.is_some())).or_insert(0) += 1;
            Ok(())
        })
        .unwrap();
    let seen = seen.into_inner();
    std::println!("(signed, same lender, rolled): {:?}", seen);
    for signed in [true, false] {
        for same in [true, false] {
            assert!(seen[&(signed, same, true)] > 20);
            assert!(seen[&(signed, same, false)] > 0);
        }
    }
}

/// The desk's own random sequences, with `roll_part` drawn between their steps.
fn part_op() -> impl Strategy<Value = (u64, u64, i128, i128)> {
    (0u64..12, 0u64..12, 0i128..=10_000, 0i128..(1_500 * U))
}

#[test]
fn random_sequences_with_partial_rolls_hold_the_invariants() {
    let seen = RefCell::new(BTreeMap::new());
    let rolled = RefCell::new(0);
    let ops = prop::collection::vec((property::op(), prop::option::of(part_op())), 20..90);
    seeded(150)
        .run(&ops, |ops| {
            let mut sim = property::Sim::new();
            for (op, part) in &ops {
                sim.apply(op, &mut seen.borrow_mut());
                sim.invariants();
                let Some((repo, offer, bps, max)) = *part else { continue };
                if let (Some(id), Some(o)) = (sim.repo_id(repo), sim.offer_id(offer)) {
                    let back = sim.w.client().repo(&id).units * bps / 10_000;
                    if checked(&sim.w, &sim.w.share_token(), id, o, back, max) {
                        sim.repos += 1;
                        *rolled.borrow_mut() += 1;
                    }
                    sim.invariants();
                }
            }
            Ok(())
        })
        .unwrap();
    std::println!("partial rolls: {}", rolled.borrow());
    assert!(rolled.into_inner() > 50);
}

#[test]
fn random_signed_sequences_with_partial_rolls_hold_the_invariants() {
    let seen = RefCell::new(BTreeMap::new());
    let rolled = RefCell::new(0);
    let ops = prop::collection::vec((signed::property::op(), prop::option::of(part_op())), 20..80);
    seeded(80)
        .run(&ops, |ops| {
            let mut sim = signed::property::Sim::new();
            for (op, part) in &ops {
                sim.apply(op, &mut seen.borrow_mut());
                sim.invariants();
                let Some((repo, offer, bps, max)) = *part else { continue };
                if let (Some(id), Some(o)) = (sim.repo_id(repo), sim.offer_id(offer)) {
                    let back = sim.s.w.client().repo(&id).units * bps / 10_000;
                    if checked(&sim.s.w, &sim.s.shares(), id, o, back, max) {
                        sim.repos += 1;
                        *rolled.borrow_mut() += 1;
                    }
                    sim.invariants();
                }
            }
            Ok(())
        })
        .unwrap();
    std::println!("partial rolls: {}", rolled.borrow());
    assert!(rolled.into_inner() > 50);
}
