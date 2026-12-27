//! Attacks that were tried and did not work. These must stay green.
use super::*;
use super::tokens::{hook, Token, TokenClient as Share};
use soroban_sdk::{
    testutils::{MockAuth, MockAuthInvoke},
    IntoVal,
};

const LOT: i128 = 1_000 * U;
const PULL: i128 = 1_010 * U;

/// Lender trustline states that leave the shares deliverable: limit exactly at the
/// balance, and buying liabilities filling the rest. The probe must not misread them.
#[test]
fn lender_limit_and_buying_liabilities_are_not_a_fault() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    let held = w.entry(&lender, &w.share_asset).balance;
    w.set_limit(&lender, &w.share_asset, held + 500);
    w.set_liabilities(&lender, &w.share_asset, 500, 0);
    w.set_limit(&seller, &w.share_asset, LOT as i64 - 1);
    assert_eq!(code(w.client().try_repurchase(&id, &PULL)), Error::ShareTransferFailed);
    assert_eq!(w.client().credit(&seller), 0);
    w.set_limit(&seller, &w.share_asset, LOT as i64);
    assert_eq!(w.client().repurchase(&id, &PULL), RepoStatus::Repurchased);
}

/// The seller fills their own line with buying liabilities, or drops the line.
#[test]
fn seller_side_line_tricks_never_pay_the_bond() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    w.set_liabilities(&seller, &w.share_asset, BIG - 1, 0);
    assert_eq!(code(w.client().try_repurchase(&id, &PULL)), Error::ShareTransferFailed);
    let key = w.trustline_key(&seller, &w.share_asset);
    let (w, a) = w.without(key, &[&lender, &seller]);
    assert_eq!(code(w.client().try_repurchase(&id, &PULL)), Error::SellerCannotReceive);
    assert_eq!(w.cash_token().balance(&a[1]), 1_100 * U);
}

/// One lender, two sellers, parallel offers, one cancelled, balances and allowance
/// exactly equal to what is owed: every order of repurchase delivers.
#[test]
fn shared_allowance_covers_every_repo_in_any_order() {
    for flip in [false, true] {
        let w = World::new();
        let lender = w.holder(100_000 * U, 0);
        let (a, b) = (w.holder(100 * U, LOT), w.holder(100 * U, LOT));
        let o1 = w.post(&lender, U, LOT);
        let o2 = w.post(&lender, U, LOT);
        let o3 = w.post(&lender, U, 5 * LOT);
        let r1 = w.client().sell(&a, &o1, &LOT, &a);
        w.client().cancel_offer(&o3);
        let r2 = w.client().sell(&b, &o2, &LOT, &b);
        // The cancelled units stay approved. Remove them: the exact sum must be enough.
        w.share_token().approve(&lender, &w.desk, &(2 * LOT), &2_000_000);
        assert_eq!(w.share_token().balance(&lender), 2 * LOT);
        let order = if flip { [r2, r1] } else { [r1, r2] };
        for id in order {
            assert_eq!(w.client().repurchase(&id, &PULL), RepoStatus::Repurchased);
        }
        assert_eq!(w.share_token().allowance(&lender, &w.desk), 0);
    }
}

/// A hostile share token is called by the desk inside repurchase. It tries to
/// re-enter, to spend the desk's cash, and to get the desk approved on the share.
/// Another lender's 5,000 of cash sits in the desk as the prize.
#[test]
fn hostile_token_cannot_reenter_or_spend_desk_cash() {
    for mode in [1u32, 2, 4] {
        let w = World::new();
        let honest = w.holder(10_000 * U, 0);
        w.post(&honest, U, 5 * LOT);
        let fund = w.env.register(super::fund::TestFund, (w.share.clone(), LOT));
        w.share_admin().set_admin(&fund);
        let h = w.env.register(hook::Hook, ());
        let evil = w.env.register(Token, (h,));
        let (lender, seller) = (w.holder(10_000 * U, 0), w.signer(100 * U, 0));
        let tok = Share::new(&w.env, &evil);
        tok.mint(&seller, &LOT);
        let Ok(Ok(o)) = w.client().try_post_offer(
            &lender, &evil, &U, &500, &(7 * 86_400), &86_400, &200, &U, &LOT, &(w.now() + 86_400),
        ) else { return };
        let id = w.client().sell(&seller, &o, &LOT, &seller);
        tok.arm(&mode, &w.desk, &w.cash, &seller, &PULL, &fund);
        let before = w.desk_cash();
        // Real authorization from here: only the seller's repurchase is signed.
        let r = w
            .client()
            .mock_auths(&[MockAuth {
                address: &seller,
                invoke: &MockAuthInvoke {
                    contract: &w.desk,
                    fn_name: "repurchase",
                    args: (id, PULL).into_val(&w.env),
                    sub_invokes: &[MockAuthInvoke {
                        contract: &w.cash,
                        fn_name: "transfer",
                        args: (seller.clone(), w.desk.clone(), PULL).into_val(&w.env),
                        sub_invokes: &[],
                    }],
                },
            }])
            .try_repurchase(&id, &PULL);
        assert!(matches!(r, Ok(Ok(RepoStatus::Repurchased))), "mode {}: {:?}", mode, r);
        assert_eq!(tok.hits(), 0, "mode {} got through", mode);
        assert_eq!(w.desk_cash(), before + LOT);
        assert!(!w.share_admin().authorized(&w.desk));
    }
}

/// The hostile token uses the seller's signed cash transfer before the desk does.
/// The desk's own pull is then unsigned, so everything reverts.
#[test]
fn hostile_token_cannot_pull_max_pay_twice() {
    let w = World::new();
    let h = w.env.register(hook::Hook, ());
    let evil = w.env.register(Token, (h,));
    let (lender, seller) = (w.holder(10_000 * U, 0), w.signer(5_000 * U, 0));
    let tok = Share::new(&w.env, &evil);
    tok.mint(&seller, &LOT);
    let Ok(Ok(o)) = w.client().try_post_offer(
        &lender, &evil, &U, &500, &(7 * 86_400), &86_400, &200, &U, &LOT, &(w.now() + 86_400),
    ) else { return };
    let id = w.client().sell(&seller, &o, &LOT, &seller);
    tok.arm(&3, &w.desk, &w.cash, &seller, &PULL, &evil);
    let before = w.cash_token().balance(&seller);
    let r = w
        .client()
        .mock_auths(&[MockAuth {
            address: &seller,
            invoke: &MockAuthInvoke {
                contract: &w.desk,
                fn_name: "repurchase",
                args: (id, PULL).into_val(&w.env),
                sub_invokes: &[MockAuthInvoke {
                    contract: &w.cash,
                    fn_name: "transfer",
                    args: (seller.clone(), w.desk.clone(), PULL).into_val(&w.env),
                    sub_invokes: &[],
                }],
            },
        }])
        .try_repurchase(&id, &PULL);
    assert!(r.is_err(), "{:?}", r);
    assert_eq!(w.cash_token().balance(&seller), before);
    // Control: with every signature granted the inner transfer does go through, so
    // it is authorization that stops it and not a broken attack.
    w.env.mock_all_auths_allowing_non_root_auth();
    w.client().repurchase(&id, &PULL);
    assert_eq!(tok.hits(), 1);
}

/// The seller's signature fixes pay_to and units. A relayer cannot change either.
#[test]
fn pay_to_and_units_cannot_be_swapped() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let (seller, thief) = (w.signer(0, 2 * LOT), w.signer(0, 0));
    let o = w.post(&lender, U, 2 * LOT);
    let try_with = |units: i128, pay_to: &Address| {
        w.client()
            .mock_auths(&[MockAuth {
                address: &seller,
                invoke: &MockAuthInvoke {
                    contract: &w.desk,
                    fn_name: "sell",
                    args: (seller.clone(), o, LOT, seller.clone()).into_val(&w.env),
                    sub_invokes: &[MockAuthInvoke {
                        contract: &w.share,
                        fn_name: "transfer",
                        args: (seller.clone(), lender.clone(), LOT).into_val(&w.env),
                        sub_invokes: &[],
                    }],
                },
            }])
            .try_sell(&seller, &o, &units, pay_to)
            .is_ok()
    };
    assert!(!try_with(LOT, &thief));
    assert!(!try_with(2 * LOT, &seller));
    assert!(try_with(LOT, &seller));
}

/// max_pay far above the debt: the seller ends down by exactly `owed`.
#[test]
fn max_pay_is_never_over_pulled() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    w.set_time(START + 12_345);
    let owed = w.client().owed(&id);
    let before = w.cash_token().balance(&seller);
    w.client().repurchase(&id, &before);
    assert_eq!(before - w.cash_token().balance(&seller), owed);
    assert_eq!(w.client().credit(&lender), owed + 20 * U);
    assert!(w.client().try_repurchase(&id, &-1).is_err());
}

/// The largest cash a classic account can move, the top rate and the longest life
/// do not overflow, so no repo can become impossible to repurchase.
#[test]
fn interest_cannot_overflow_into_a_stuck_repo() {
    let mut r = Repo {
        id: 1,
        seller: Address::generate(&Env::default()),
        lender: Address::generate(&Env::default()),
        asset: Address::generate(&Env::default()),
        units: 1,
        cash: i64::MAX as i128,
        rate_bps: MAX_RATE_BPS,
        opened_at: 0,
        matures_at: MAX_TERM,
        grace_ends_at: MAX_TERM + MAX_GRACE,
        bond: 1,
        status: RepoStatus::Open,
    };
    let top = owed_at(&r, r.grace_ends_at).unwrap();
    assert!(top > r.cash && top < r.cash * 110 / 100);
    r.cash = 1;
    assert_eq!(owed_at(&r, 3_600 * 24).unwrap(), 2);
}

/// At the last grace second only the seller can act, one second later only the lender.
#[test]
fn grace_boundary_has_no_gap_and_no_overlap() {
    for late in [0u64, 1] {
        let w = World::new();
        let (_, _, id) = w.repo();
        w.set_time(w.client().repo(&id).grace_ends_at + late);
        let close = w.client().try_close_default(&id).is_ok();
        let buy = w.client().try_repurchase(&id, &PULL).is_ok();
        assert_eq!((close, buy), (late == 1, late == 0));
    }
}

#[test]
fn views_are_bounded_at_any_argument() {
    let w = World::new();
    let lender = w.holder(100_000 * U, 0);
    for _ in 0..55 {
        w.post(&lender, U, U);
    }
    assert_eq!(w.client().offers(&0, &u32::MAX).len(), PAGE);
    assert_eq!(w.client().offers(&51, &u32::MAX).len(), 5);
    assert_eq!(w.client().offers(&u64::MAX, &u32::MAX).len(), 0);
}

/// Wherever the ledger is inside a bucket, the approval outlives offer life, term
/// and grace together.
#[test]
fn allowance_outlives_the_longest_repo() {
    let life = ((MAX_OFFER_LIFE + MAX_TERM + MAX_GRACE) / 5) as u32;
    for seq in (1_000..ALLOWANCE_BUCKET * 2 + 1_000).step_by(997) {
        let max = seq + 3_110_400 - 1;
        let live = max / ALLOWANCE_BUCKET * ALLOWANCE_BUCKET;
        assert!(live > seq + 4 * life);
    }
}

/// Issuer action in each state of an open repo. Prints who holds what, at a share
/// value of 1.00, price 0.95, bond 2%, before interest.
#[test]
fn issuer_actions_by_state() {
    for case in ["freeze lender", "claw lender", "freeze seller", "freeze both"] {
        let w = World::new();
        let lender = w.holder(10_000 * U, 0);
        let seller = w.holder(100 * U, LOT);
        let o = w.post(&lender, U * 95 / 100, LOT);
        let id = w.client().sell(&seller, &o, &LOT, &seller);
        match case {
            "freeze lender" => w.share_admin().set_authorized(&lender, &false),
            "claw lender" => w.share_admin().clawback(&lender, &LOT),
            "freeze seller" => w.share_admin().set_authorized(&seller, &false),
            _ => {
                w.share_admin().set_authorized(&seller, &false);
                w.share_admin().set_authorized(&lender, &false);
            }
        }
        let buy = w.client().try_repurchase(&id, &(960 * U));
        if buy.is_err() {
            assert_eq!(code(buy), Error::SellerCannotReceive);
            w.set_time(w.client().repo(&id).grace_ends_at + 1);
            w.client().close_default(&id);
        }
        let cash = |a: &Address| (w.cash_token().balance(a) + w.client().credit(a)) / U;
        std::println!(
            "{}: {:?}; seller cash {:+} shares {}; lender cash {:+} shares {}",
            case, w.client().repo(&id).status,
            cash(&seller) - 100, w.share_token().balance(&seller) / U,
            cash(&lender) - 10_000, w.share_token().balance(&lender) / U,
        );
        let seller_wins = case == "freeze lender" || case == "claw lender";
        assert_eq!(cash(&seller) - 100, if seller_wins { 969 } else { 950 });
        w.assert_no_shares_in_desk();
    }
}
