//! Signed delivery against Spiko's own token and permission manager, built from
//! their source by scripts/build-spiko.sh. No allowance exists on that token.
use super::*;
use soroban_sdk::{
    testutils::{MockAuth, MockAuthInvoke},
    vec, IntoVal, Symbol, Val, Vec,
};

/// Spiko shares have 5 decimals. 1,000 of them:
pub const LOT: i128 = 1_000 * 100_000;
/// 1.00 USDC a share, quoted per 10_000_000 raw units (100 shares).
pub const PRICE: i128 = 100 * U;
const CASH: i128 = 1_000 * U;
const BOND: i128 = 20 * U;
const WEEK: u64 = 7 * 86_400;
const DAY: u64 = 86_400;

fn wasm(name: &str) -> StdVec<u8> {
    let path = std::format!("{}/../../target/spiko/{}.wasm", env!("CARGO_MANIFEST_DIR"), name);
    std::fs::read(&path).unwrap_or_else(|e| {
        panic!("{}: {}. Run scripts/build-spiko.sh first: these tests use Spiko's contracts.", path, e)
    })
}

pub struct Spiko {
    pub w: World,
    pub token: Address,
    pub manager: Address,
    pub admin: Address,
}

impl Spiko {
    pub fn new() -> Spiko {
        let w = World::new();
        let env = &w.env;
        let admin = Address::generate(env);
        let manager = env.register(wasm("permission_manager").as_slice(), (admin.clone(),));
        let token = env.register(
            wasm("token").as_slice(),
            (
                admin.clone(),
                soroban_sdk::String::from_str(env, "Spiko US T-Bills"),
                soroban_sdk::String::from_str(env, "USTBL"),
                5u32,
            ),
        );
        let s = Spiko { w, token, manager, admin };
        s.call(&s.token, "set_permission_manager", vec![&s.w.env, s.manager.into_val(&s.w.env)]);
        for role in ["WLISTER", "MINTER", "PAUSER"] {
            s.role("grant_role", &s.admin, role);
        }
        s
    }

    fn call(&self, id: &Address, f: &str, args: Vec<Val>) {
        self.w
            .env
            .invoke_contract::<Val>(id, &Symbol::new(&self.w.env, f), args);
    }

    fn role(&self, f: &str, who: &Address, role: &str) {
        let env = &self.w.env;
        self.call(
            &self.manager,
            f,
            vec![
                env,
                self.admin.into_val(env),
                who.into_val(env),
                Symbol::new(env, role).into_val(env),
            ],
        );
    }

    pub fn allow(&self, who: &Address, on: bool) {
        let f = if on { "grant_role" } else { "revoke_role" };
        let env = &self.w.env;
        let has: Option<u32> = env.invoke_contract(
            &self.manager,
            &Symbol::new(env, "has_role"),
            vec![env, who.into_val(env), Symbol::new(env, "WLISTED").into_val(env)],
        );
        if has.is_some() != on {
            self.role(f, who, "WLISTED");
        }
    }

    pub fn pause(&self, on: bool) {
        let f = if on { "pause" } else { "unpause" };
        self.call(&self.token, f, vec![&self.w.env, self.admin.into_val(&self.w.env)]);
    }

    pub fn shares(&self) -> TokenClient<'_> {
        TokenClient::new(&self.w.env, &self.token)
    }

    pub fn holder(&self, cash: i128, shares: i128) -> Address {
        let who = self.w.holder(cash, 0);
        self.allow(&who, true);
        if shares > 0 {
            let env = &self.w.env;
            self.call(
                &self.token,
                "mint",
                vec![env, who.into_val(env), shares.into_val(env), self.admin.into_val(env)],
            );
        }
        who
    }

    pub fn terms(&self, units: i128) -> Terms {
        Terms {
            price: PRICE,
            rate_bps: 500,
            term_secs: WEEK,
            grace_secs: DAY,
            bond_bps: 200,
            min_units: 1_000_000,
            units,
            expires_at: self.w.now() + DAY,
        }
    }

    pub fn post(&self, lender: &Address, units: i128) -> u64 {
        self.w
            .client()
            .post_signed_offer(lender, &self.token, &DAY, &self.terms(units))
    }

    /// An open repo of 1,000 shares; the seller keeps one raw unit.
    pub fn repo(&self) -> (Address, Address, u64) {
        let lender = self.holder(10_000 * U, 0);
        let seller = self.holder(100 * U, LOT + 1);
        let offer = self.post(&lender, LOT);
        let id = self.w.client().sell(&seller, &offer, &LOT, &seller);
        (lender, seller, id)
    }

    /// A repo already in `Returning`, requested one day in.
    pub fn returning(&self) -> (Address, Address, u64, i128) {
        let (lender, seller, id) = self.repo();
        self.w.set_time(START + DAY);
        let owed = self.w.client().owed(&id);
        self.w.client().request_return(&id, &owed);
        (lender, seller, id, owed)
    }
}

/// A call that must fail inside the Spiko token or for a missing signature.
fn fails<T: std::fmt::Debug, C: std::fmt::Debug>(
    r: Result<Result<T, C>, Result<Error, soroban_sdk::InvokeError>>,
) {
    assert!(r.is_err(), "expected a failure, got {:?}", r);
    assert!(!matches!(r, Err(Ok(_))), "failed with a desk error instead: {:?}", r);
}

#[test]
fn spiko_token_has_no_allowance_functions() {
    let s = Spiko::new();
    let a = s.holder(0, LOT);
    assert!(s.shares().try_allowance(&a, &s.w.desk).is_err());
    assert!(s.shares().try_approve(&a, &s.w.desk, &1, &10_000).is_err());
    assert!(s.shares().try_transfer_from(&s.w.desk, &a, &a, &1).is_err());
}

#[test]
fn signed_offers_and_allowance_offers_keep_to_their_tokens() {
    let s = Spiko::new();
    let c = s.w.client();
    let lender = s.holder(10_000 * U, 0);
    let t = s.terms(LOT);
    assert_eq!(code(c.try_post_signed_offer(&lender, &s.w.share, &DAY, &t)), Error::UseAllowance);
    assert_eq!(code(c.try_post_signed_offer(&lender, &s.w.cash, &DAY, &t)), Error::BadAsset);
    assert_eq!(code(c.try_post_signed_offer(&lender, &lender, &DAY, &t)), Error::BadAsset);
    assert_eq!(
        code(c.try_post_offer(
            &lender, &s.token, &PRICE, &500, &WEEK, &3600, &200, &1, &LOT, &(START + 100),
        )),
        Error::BadAsset
    );
    for bad in [3_599, 3 * DAY + 1] {
        assert_eq!(
            code(c.try_post_signed_offer(&lender, &s.token, &bad, &t)),
            Error::InvalidDelivery
        );
    }
    let mut zero = t.clone();
    zero.price = 0;
    assert_eq!(code(c.try_post_signed_offer(&lender, &s.token, &DAY, &zero)), Error::InvalidPrice);
    for ok in [3_600, 3 * DAY] {
        let id = c.post_signed_offer(&lender, &s.token, &ok, &t);
        let o = c.offer(&id);
        assert_eq!((o.delivery, o.delivery_secs), (Delivery::Signed, ok));
    }
}

#[test]
fn sell_moves_spiko_shares_and_requires_one_unit_kept() {
    let s = Spiko::new();
    let lender = s.holder(10_000 * U, 0);
    let seller = s.holder(0, LOT);
    let offer = s.post(&lender, LOT);
    let c = s.w.client();
    assert_eq!(code(c.try_sell(&seller, &offer, &LOT, &seller)), Error::KeepOneUnit);
    let id = c.sell(&seller, &offer, &(LOT - 1), &seller);
    assert_eq!(s.shares().balance(&lender), LOT - 1);
    assert_eq!(s.shares().balance(&seller), 1);
    let r = c.repo(&id);
    assert_eq!(r.delivery, Delivery::Signed);
    assert_eq!((r.cash, r.owed, r.deliver_by), ((LOT - 1) * PRICE / U, 0, 0));
    assert_eq!(s.shares().balance(&s.w.desk), 0);
}

#[test]
fn a_lender_off_the_allowlist_cannot_be_sold_to() {
    let s = Spiko::new();
    let lender = s.holder(10_000 * U, 0);
    let seller = s.holder(0, LOT + 1);
    let offer = s.post(&lender, LOT);
    s.allow(&lender, false);
    fails(s.w.client().try_sell(&seller, &offer, &LOT, &seller));
    assert_eq!(s.shares().balance(&seller), LOT + 1);
}

#[test]
fn request_return_stops_interest_and_holds_the_payment() {
    let grace_end = START + WEEK + DAY;
    for t in [START, START + DAY, grace_end] {
        let s = Spiko::new();
        let (_, seller, id) = s.repo();
        let c = s.w.client();
        s.w.set_time(t);
        let owed = c.owed(&id);
        assert_eq!(owed, expected_owed(CASH, 500, (t - START) as i128));
        assert_eq!(code(c.try_request_return(&id, &(owed - 1))), Error::MaxPayExceeded);
        c.request_return(&id, &(owed + 7 * U));
        let r = c.repo(&id);
        let due = t.max(START + WEEK) + DAY;
        assert_eq!((r.status, r.owed, r.deliver_by), (RepoStatus::Returning, owed, due));
        assert_eq!(s.w.cash_token().balance(&seller), 1_100 * U - owed);
        assert_eq!(s.w.desk_cash(), owed + BOND);
        s.w.set_time(t + 3 * DAY);
        assert_eq!(c.owed(&id), owed);
        assert_eq!(code(c.try_request_return(&id, &owed)), Error::RepoNotOpen);
        assert_eq!(code(c.try_repurchase(&id, &owed)), Error::RepoNotOpen);
    }
    let s = Spiko::new();
    let (_, _, id) = s.repo();
    s.w.set_time(grace_end + 1);
    assert_eq!(code(s.w.client().try_request_return(&id, &(2 * CASH))), Error::GraceExpired);
}

#[test]
fn modes_do_not_cross() {
    let s = Spiko::new();
    let c = s.w.client();
    let (_, _, signed) = s.repo();
    let (_, _, allowance) = s.w.repo();
    assert_eq!(code(c.try_repurchase(&signed, &(2 * CASH))), Error::WrongDelivery);
    assert_eq!(code(c.try_request_return(&allowance, &(2 * CASH))), Error::WrongDelivery);
    assert_eq!(code(c.try_deliver(&allowance)), Error::RepoNotReturning);
    assert_eq!(code(c.try_claim_failed(&allowance)), Error::RepoNotReturning);
    let other = s.holder(10_000 * U, 0);
    let signed_offer = s.post(&other, LOT);
    assert_eq!(code(c.try_roll(&signed, &signed_offer, &(100 * U))), Error::RollUnsupported);
    assert_eq!(code(c.try_roll(&allowance, &signed_offer, &(100 * U))), Error::WrongDelivery);
}

/// A repo requested one day in falls due one day after maturity.
const DUE: u64 = START + WEEK + DAY;

#[test]
fn an_early_request_does_not_bring_the_deadline_before_maturity() {
    let s = Spiko::new();
    let (_, _, id, _) = s.returning();
    let c = s.w.client();
    assert_eq!(c.repo(&id).deliver_by, DUE);
    s.w.set_time(DUE);
    assert_eq!(code(c.try_claim_failed(&id)), Error::DeliveryPending);
    // Requested inside grace, the window runs from the request.
    let s = Spiko::new();
    let (_, _, id) = s.repo();
    let t = START + WEEK + 100;
    s.w.set_time(t);
    let c = s.w.client();
    c.request_return(&id, &c.owed(&id));
    assert_eq!(c.repo(&id).deliver_by, t + DAY);
}

/// Until the seller claims, the lender may still deliver, also after the
/// deadline: a pause lifted late must not cost an honest lender the bond.
#[test]
fn deliver_pays_the_lender_as_long_as_nobody_claimed() {
    for t in [START + DAY, DUE, DUE + 1, DUE + 3 * DAY] {
        let s = Spiko::new();
        let (lender, seller, id, owed) = s.returning();
        let c = s.w.client();
        s.w.set_time(t);
        s.pause(true);
        fails(c.try_deliver(&id));
        s.pause(false);
        c.deliver(&id);
        assert_eq!(s.shares().balance(&seller), LOT + 1);
        assert_eq!(s.shares().balance(&lender), 0);
        assert_eq!(c.repo(&id).status, RepoStatus::Repurchased);
        assert_eq!(c.credit(&lender), owed + BOND);
        assert_eq!(s.w.desk_cash(), owed + BOND);
        assert_eq!(code(c.try_deliver(&id)), Error::RepoNotReturning);
        assert_eq!(code(c.try_claim_failed(&id)), Error::RepoNotReturning);
        assert_eq!(s.shares().balance(&s.w.desk), 0);
    }
}

/// `claim_failed` depends on Spiko's token accepting a transfer to oneself.
#[test]
fn spiko_accepts_a_one_unit_transfer_to_oneself() {
    let s = Spiko::new();
    let who = s.holder(0, 1);
    s.shares().transfer(&who, &who, &1);
    assert_eq!(s.shares().balance(&who), 1);
    s.allow(&who, false);
    assert!(s.shares().try_transfer(&who, &who, &1).is_err());
}

#[test]
fn a_missed_delivery_refunds_the_seller_and_pays_the_bond() {
    let s = Spiko::new();
    let (lender, seller, id, _) = s.returning();
    let c = s.w.client();
    s.w.set_time(DUE);
    assert_eq!(code(c.try_claim_failed(&id)), Error::DeliveryPending);
    s.w.set_time(DUE + 1);
    c.claim_failed(&id);
    assert_eq!(s.w.cash_token().balance(&seller), 1_100 * U + BOND);
    assert_eq!(s.shares().balance(&seller), 1);
    assert_eq!(s.shares().balance(&lender), LOT);
    assert_eq!(c.repo(&id).status, RepoStatus::FailedDelivery);
    assert_eq!((c.credit(&lender), s.w.desk_cash()), (0, 0));
    assert_eq!(code(c.try_claim_failed(&id)), Error::RepoNotReturning);
}

/// The seller off the allowlist, the token paused, or the spare unit gone: the
/// proof transfer fails and nothing is paid.
#[test]
fn a_seller_who_cannot_receive_cannot_claim_the_bond() {
    type Break = fn(&Spiko, &Address, bool);
    // Only the first two also stop a delivery: without its spare unit a seller
    // could still be sent shares, it just has not proved it.
    let blocks: [(Break, bool); 3] = [
        (|s, seller, on| s.allow(seller, !on), true),
        (|s, _, on| s.pause(on), true),
        (|s, seller, on| {
            let sink = s.holder(0, 0);
            if on {
                s.shares().transfer(seller, &sink, &1);
            } else {
                let donor = s.holder(0, 1);
                s.shares().transfer(&donor, seller, &1);
            }
        }, false),
    ];
    for (block, stops_delivery) in blocks {
        let s = Spiko::new();
        let (lender, seller, id, owed) = s.returning();
        let c = s.w.client();
        block(&s, &seller, true);
        if stops_delivery {
            fails(c.try_deliver(&id));
        }
        s.w.set_time(DUE + 1);
        fails(c.try_claim_failed(&id));
        assert_eq!(c.repo(&id).status, RepoStatus::Returning);
        assert_eq!(s.w.desk_cash(), owed + BOND);
        block(&s, &seller, false);
        c.claim_failed(&id);
        assert_eq!(c.credit(&lender), 0);
    }
}

#[test]
fn an_unclaimed_return_is_unwound_with_no_winner() {
    let s = Spiko::new();
    let (lender, seller, id, owed) = s.returning();
    let c = s.w.client();
    s.allow(&seller, false);
    let deliver_by = c.repo(&id).deliver_by;
    s.w.set_time(deliver_by + CLAIM_SECS);
    assert_eq!(code(c.try_close_default(&id)), Error::DeliveryPending);
    s.w.set_time(deliver_by + CLAIM_SECS + 1);
    c.close_default(&id);
    assert_eq!(c.repo(&id).status, RepoStatus::Unwound);
    assert_eq!((c.credit(&seller), c.credit(&lender)), (owed, BOND));
    assert_eq!(s.shares().balance(&lender), LOT);
    assert_eq!(c.withdraw(&seller), owed);
    assert_eq!(c.withdraw(&lender), BOND);
    assert_eq!(s.w.cash_token().balance(&seller), 1_100 * U);
    assert_eq!(s.w.desk_cash(), 0);
    assert_eq!(code(c.try_close_default(&id)), Error::RepoNotOpen);
    assert_eq!(code(c.try_claim_failed(&id)), Error::RepoNotReturning);
}

/// A lender who is taken off the allowlist, or moved the shares, is at fault.
#[test]
fn a_lender_who_cannot_deliver_pays_the_bond() {
    for revoke in [true, false] {
        let s = Spiko::new();
        let (lender, seller, id, _) = s.returning();
        let c = s.w.client();
        if revoke {
            s.allow(&lender, false);
        } else {
            let sink = s.holder(0, 0);
            s.shares().transfer(&lender, &sink, &1);
            assert!(c.delivery_status(&id).lender_fault);
        }
        fails(c.try_deliver(&id));
        s.w.set_time(DUE + 1);
        c.claim_failed(&id);
        assert_eq!(s.w.cash_token().balance(&seller), 1_100 * U + BOND);
    }
}

#[test]
fn an_open_signed_repo_defaults_like_any_other() {
    let s = Spiko::new();
    let (lender, _, id) = s.repo();
    let c = s.w.client();
    let grace_end = START + WEEK + DAY;
    s.w.set_time(grace_end);
    assert_eq!(code(c.try_close_default(&id)), Error::GraceNotOver);
    s.w.set_time(grace_end + 1);
    c.close_default(&id);
    assert_eq!(c.repo(&id).status, RepoStatus::Defaulted);
    assert_eq!(c.credit(&lender), BOND);
    assert_eq!(s.shares().balance(&lender), LOT);
}

/// The lender signs `deliver` but leaves the share transfer out of the
/// signature. It must revert, not count as the seller's failure.
#[test]
fn a_lender_cannot_fake_a_seller_failure_by_withholding_a_signature() {
    let s = Spiko::new();
    let env = &s.w.env;
    // A contract wallet, so its signature can be given piece by piece.
    let lender = Address::generate(env);
    s.allow(&lender, true);
    StellarAssetClient::new(env, &s.w.cash).mint(&lender, &(10_000 * U));
    let seller = s.holder(100 * U, LOT + 1);
    let offer = s.post(&lender, LOT);
    let id = s.w.client().sell(&seller, &offer, &LOT, &seller);
    let owed = s.w.client().owed(&id);
    s.w.client().request_return(&id, &owed);
    env.mock_auths(&[MockAuth {
        address: &lender,
        invoke: &MockAuthInvoke {
            contract: &s.w.desk,
            fn_name: "deliver",
            args: (id,).into_val(env),
            sub_invokes: &[],
        },
    }]);
    fails(s.w.client().try_deliver(&id));
    assert_eq!(s.w.client().repo(&id).status, RepoStatus::Returning);
    assert_eq!(s.w.client().credit(&lender), 0);
    assert_eq!(s.w.desk_cash(), owed + BOND);
    // Control: the same signature with the share transfer in it delivers.
    env.mock_auths(&[MockAuth {
        address: &lender,
        invoke: &MockAuthInvoke {
            contract: &s.w.desk,
            fn_name: "deliver",
            args: (id,).into_val(env),
            sub_invokes: &[MockAuthInvoke {
                contract: &s.token,
                fn_name: "transfer",
                args: (lender.clone(), seller.clone(), LOT).into_val(env),
                sub_invokes: &[],
            }],
        },
    }]);
    s.w.client().deliver(&id);
    assert_eq!(s.shares().balance(&seller), LOT + 1);
}

#[test]
fn every_signed_step_needs_its_signer() {
    let s = Spiko::new();
    let (_, _, id) = s.repo();
    let (_, _, returning) = s.repo();
    let owed = s.w.client().owed(&returning);
    s.w.client().request_return(&returning, &owed);
    s.w.env.set_auths(&[]);
    let c = s.w.client();
    assert!(c.try_request_return(&id, &(2 * CASH)).is_err());
    assert!(c.try_deliver(&returning).is_err());
    s.w.set_time(DUE + 1);
    assert!(c.try_claim_failed(&returning).is_err());
}

mod property;
