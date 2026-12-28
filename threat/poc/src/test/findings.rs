//! Each test states the property that SHOULD hold, so it FAILS while the finding
//! is open and passes once it is fixed. Ids match threat/FINDINGS.md.
use super::*;
use soroban_sdk::{
    testutils::{MockAuth, MockAuthInvoke},
    vec, IntoVal, Vec,
};

const LOT: i128 = 1_000 * U;

fn post(w: &World, lender: &Address, price: i128, bond_bps: u32, min: i128, units: i128) -> u64 {
    w.client().post_offer(
        lender, &w.share, &price, &500, &(7 * 86_400), &86_400, &bond_bps, &min, &units,
        &(w.now() + 86_400),
    )
}

/// Cash in hand, plus credit, plus shares at `nav`.
fn wealth(w: &World, who: &Address, nav: i128) -> i128 {
    w.cash_token().balance(who) + w.client().credit(who) + w.share_token().balance(who) * nav / UNIT
}

/// F-01. Haircut 5%, bond 2%: the lender revokes the allowance at no cost and
/// keeps 1,000 worth of shares for 969.
#[test]
fn f01_lender_must_not_profit_from_failing() {
    let result = |fail: bool| {
        let w = World::new();
        let lender = w.holder(10_000 * U, 0);
        let seller = w.holder(100 * U, LOT);
        let (l0, s0) = (wealth(&w, &lender, U), wealth(&w, &seller, U));
        let o = post(&w, &lender, U * 95 / 100, 200, U, LOT);
        let id = w.client().sell(&seller, &o, &LOT, &seller);
        w.set_time(START + 7 * 86_400);
        if fail {
            w.share_token().approve(&lender, &w.desk, &0, &0);
        }
        w.client().repurchase(&id, &w.client().owed(&id));
        (wealth(&w, &lender, U) - l0, wealth(&w, &seller, U) - s0)
    };
    let (honest, _) = result(false);
    let (failing, seller) = result(true);
    std::println!("lender gain honest={} failing={} seller={}", honest, failing, seller);
    assert!(failing <= honest, "failing pays the lender {} against {} for honouring", failing, honest);
}

/// F-02. One 1,000 share lot, looped inside one second, empties a 100,000 share offer.
/// The attacker pays nothing and the lender earns nothing.
#[test]
fn f02_round_trip_must_not_empty_an_offer_for_free() {
    let w = World::new();
    let lender = w.holder(200_000 * U, 0);
    let attacker = w.holder(100 * U, LOT);
    let (a0, l0) = (wealth(&w, &attacker, U), wealth(&w, &lender, U));
    let o = post(&w, &lender, U, 200, U, 100 * LOT);
    for _ in 0..100 {
        // Units of an offer that is already protected would end the loop early.
        let id = w.client().sell(&attacker, &o, &LOT, &attacker);
        if w.client().try_repurchase(&id, &(LOT + U)).is_err() {
            break;
        }
    }
    let left = w.client().offer(&o).units_left;
    let paid = a0 - wealth(&w, &attacker, U);
    std::println!("units left {} attacker paid {} lender earned {}", left, paid, wealth(&w, &lender, U) - l0);
    assert!(left > 0 || paid > 0, "offer emptied, attacker paid {}", paid);
}

/// F-03a. The lender revokes the allowance while an offer is live. A seller sells
/// into it and takes the bond in the same second.
#[test]
fn f03_sell_must_reject_a_lender_who_cannot_deliver() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let seller = w.holder(0, LOT);
    let o = post(&w, &lender, U, 200, U, LOT);
    w.share_token().approve(&lender, &w.desk, &0, &0);
    let sold = w.client().try_sell(&seller, &o, &LOT, &seller);
    if let Ok(Ok(id)) = &sold {
        w.client().repurchase(id, &0);
        std::println!("seller now holds {} cash for {} of shares", w.cash_token().balance(&seller), LOT);
    }
    assert!(sold.is_err(), "a repo that is already failed was opened");
}

/// F-03b. The same through roll.
#[test]
fn f03_roll_must_reject_a_lender_who_cannot_deliver() {
    let w = World::new();
    let (_, seller, id) = w.repo();
    let second = w.holder(10_000 * U, 0);
    let o = post(&w, &second, U, 200, U, LOT);
    w.share_token().approve(&second, &w.desk, &0, &0);
    assert!(w.client().try_roll(&id, &o, &0).is_err(), "rolled into a failed repo for {:?}", seller);
}

/// F-04. The share is a contract token whose transfer calls a compliance hook. The
/// seller calls repurchase from deep in the call stack: the reads fit under the
/// host's frame limit, the transfer's inner call does not, and neither does the
/// lender to lender probe. The honest lender is judged at fault.
#[test]
fn f04_call_depth_must_not_make_a_lender_fault() {
    use super::tokens::{diver, hook, Token, TokenClient as Share};
    for depth in 94..99u32 {
        let w = World::new();
        w.env.mock_all_auths_allowing_non_root_auth();
        w.env.cost_estimate().budget().reset_unlimited();
        w.env.cost_estimate().disable_resource_limits();
        let h = w.env.register(hook::Hook, ());
        let share = w.env.register(Token, (h,));
        let lender = w.holder(10_000 * U, 0);
        let seller = w.env.register(diver::Diver, ());
        Share::new(&w.env, &share).mint(&seller, &LOT);
        let offered = w.client().try_post_offer(
            &lender, &share, &U, &500, &(7 * 86_400), &86_400, &200, &U, &LOT, &(w.now() + 86_400),
        );
        let Ok(Ok(o)) = offered else { return }; // fixed: the desk refuses this token
        let id = w.client().sell(&seller, &o, &LOT, &seller);
        let d = w.client().delivery_status(&id);
        assert!(!d.lender_fault, "lender can deliver");

        let mut path: Vec<Address> = Vec::new(&w.env);
        for _ in 0..depth {
            path.push_back(w.env.register(diver::Diver, ()));
        }
        path.push_back(seller.clone());
        let first = path.pop_front().unwrap();
        let r = diver::DiverClient::new(&w.env, &first).try_dive(&path, &w.desk, &id);
        std::println!("depth {}: {:?}", depth, r);
        assert!(
            r != Ok(Ok(RepoStatus::FailedDelivery as u32)),
            "depth {}: honest lender lost the bond, seller holds {} cash",
            depth, w.cash_token().balance(&seller)
        );
    }
}

/// F-05. The issuer freezes the seller. The lender then disposes of the shares.
/// Nobody can report it, and the lender gets the bond back after grace.
#[test]
fn f05_lender_without_shares_must_not_recover_the_bond() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    let sink = w.holder(0, 0);
    w.share_admin().set_authorized(&seller, &false);
    w.share_token().transfer(&lender, &sink, &LOT);
    let r = w.client().try_repurchase(&id, &0);
    std::println!("repurchase: {:?}", r);
    w.set_time(w.client().repo(&id).grace_ends_at + 1);
    let _ = w.client().try_close_default(&id);
    assert_eq!(w.client().credit(&lender), 0, "lender sold the shares and still took the bond");
}

/// F-06. The cash issuer blocks the desk contract. No seller can repurchase, and
/// every open repo ends as a default with the lender keeping the shares.
#[test]
fn f06_cash_issuer_block_must_not_default_a_paying_seller() {
    let w = World::new();
    let (lender, _seller, id) = w.repo();
    // Circle's USDC is AUTH_REVOCABLE. Same flag here.
    w.cash_issuer.set_flag(IssuerFlags::RevocableFlag);
    StellarAssetClient::new(&w.env, &w.cash).set_authorized(&w.desk, &false);
    let r = w.client().try_repurchase(&id, &w.client().owed(&id));
    std::println!("repurchase: {:?}", r);
    w.set_time(w.client().repo(&id).grace_ends_at + 1);
    let closed = w.client().try_close_default(&id);
    assert!(closed.is_err(), "defaulted: lender keeps {} shares", w.share_token().balance(&lender));
}

/// F-07. The seller simulates while the lender is at fault, so the signed tree has
/// no cash transfer. The lender repairs the allowance first. The call reverts.
#[test]
fn f07_fault_signature_must_survive_a_lender_repair() {
    let w = World::new();
    let lender = w.signer(10_000 * U, 0);
    let seller = w.signer(100 * U, LOT);
    let o = post(&w, &lender, U, 200, U, LOT);
    let id = w.client().sell(&seller, &o, &LOT, &seller);
    let max = 1_010 * U;
    // Control: the same signature works while the fault lasts.
    for repaired in [false, true] {
    w.env.mock_all_auths();
    let seller = seller.clone();
    let o = post(&w, &lender, U, 200, U, LOT);
    w.share_admin().mint(&seller, &LOT);
    let id = if repaired { id } else { w.client().sell(&seller, &o, &LOT, &seller) };
    w.share_token().approve(&lender, &w.desk, &0, &0);
    if repaired {
        w.share_token().approve(&lender, &w.desk, &LOT, &2_000_000);
    }
    let r = w
        .client()
        .mock_auths(&[MockAuth {
            address: &seller,
            invoke: &MockAuthInvoke {
                contract: &w.desk,
                fn_name: "repurchase",
                args: (id, max).into_val(&w.env),
                sub_invokes: &[],
            },
        }])
        .try_repurchase(&id, &max);
    assert!(matches!(r, Ok(Ok(_))), "lender repaired first: {}, result {:?}", repaired, r);
    }
}

/// F-08. A repurchase lands between the lender's simulation and post_offer. The
/// allowance moved, so the signed approve no longer matches.
#[test]
fn f08_post_offer_must_survive_a_repurchase_in_between() {
    let w = World::new();
    let lender = w.signer(10_000 * U, 0);
    let seller = w.signer(100 * U, LOT);
    let o = post(&w, &lender, U, 200, U, LOT);
    let id = w.client().sell(&seller, &o, &LOT, &seller);
    // Control first: with no repurchase in between the same signature posts.
    for raced in [false, true] {
    w.env.mock_all_auths();
    let live = w.env.ledger().max_live_until_ledger() / ALLOWANCE_BUCKET * ALLOWANCE_BUCKET;
    let signed_allowance = w.share_token().allowance(&lender, &w.desk) + LOT;
    let expires = w.now() + 86_400;
    if raced {
        w.client().repurchase(&id, &(1_010 * U));
    }
    let r = w
        .client()
        .mock_auths(&[MockAuth {
            address: &lender,
            invoke: &MockAuthInvoke {
                contract: &w.desk,
                fn_name: "post_offer",
                args: vec![
                    &w.env,
                    lender.into_val(&w.env),
                    w.share.into_val(&w.env),
                    U.into_val(&w.env),
                    500u32.into_val(&w.env),
                    (7 * 86_400u64).into_val(&w.env),
                    86_400u64.into_val(&w.env),
                    200u32.into_val(&w.env),
                    U.into_val(&w.env),
                    LOT.into_val(&w.env),
                    expires.into_val(&w.env),
                ],
                sub_invokes: &[
                    MockAuthInvoke {
                        contract: &w.cash,
                        fn_name: "transfer",
                        args: (lender.clone(), w.desk.clone(), 1_020 * U).into_val(&w.env),
                        sub_invokes: &[],
                    },
                    MockAuthInvoke {
                        contract: &w.share,
                        fn_name: "approve",
                        args: (lender.clone(), w.desk.clone(), signed_allowance, live).into_val(&w.env),
                        sub_invokes: &[],
                    },
                ],
            },
        }])
        .try_post_offer(
            &lender, &w.share, &U, &500, &(7 * 86_400), &86_400, &200, &U, &LOT, &expires,
        );
    assert!(matches!(r, Ok(Ok(_))), "repurchase in between: {}, result {:?}", raced, r);
    }
}

/// F-09. SPEC I1 is an equality. One stroop sent to the desk breaks it forever.
#[test]
fn f09_i1_must_hold_after_a_donation() {
    let w = World::new();
    let (_, seller, id) = w.repo();
    w.cash_token().transfer(&seller, &w.desk, &1);
    assert_eq!(w.desk_cash(), w.client().repo(&id).bond, "I1 as an equality");
}
