//! Changes in the second version: allowance release on cancel, cheaper lender reads, counters.
use super::signed::Spiko;
use super::*;

/// CPU instructions of the one call `f` makes, from a fresh budget.
fn cpu<T>(env: &Env, f: impl FnOnce() -> T) -> u64 {
    let mut budget = env.cost_estimate().budget();
    budget.reset_default();
    f();
    budget.cpu_instruction_cost()
}

/// The allowance `post` added for units no repo can need goes back on cancel. The
/// 400 sold units are in a repo and stay approved, and so does an approval the
/// lender gave on its own.
#[test]
fn cancel_takes_back_the_allowance_of_the_unsold_units() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let seller = w.holder(100 * U, 1_000 * U);
    let own = 50 * U;
    w.share_token().approve(&lender, &w.desk, &own, &w.env.ledger().max_live_until_ledger());
    let offer = w.post(&lender, U, 1_000 * U);
    let id = w.client().sell(&seller, &offer, &(400 * U), &seller);
    assert_eq!(w.share_token().allowance(&lender, &w.desk), own + 1_000 * U);
    w.client().cancel_offer(&offer);
    assert_eq!(w.share_token().allowance(&lender, &w.desk), own + 400 * U);
    // The repo still delivers with what is left.
    assert_eq!(w.client().repurchase(&id, &(500 * U)), RepoStatus::Repurchased);
    assert_eq!(w.share_token().balance(&seller), 1_000 * U);
    assert_eq!(w.share_token().allowance(&lender, &w.desk), own);
}

/// A lender frozen on the share, or with an approval that is already gone, still
/// gets the refund.
#[test]
fn cancel_still_refunds_when_the_allowance_cannot_be_released() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let offer = w.post(&lender, U, 1_000 * U);
    w.share_admin().set_authorized(&lender, &false);
    w.share_token().approve(&lender, &w.desk, &0, &0);
    w.client().cancel_offer(&offer);
    assert_eq!(w.cash_token().balance(&lender), 10_000 * U);
    assert_eq!(w.desk_cash(), 0);
    assert_eq!(w.share_token().allowance(&lender, &w.desk), 0);
}

/// The lender-fault check reads the lender only. It no longer reads the seller a
/// second time, and no longer reads an authorization or allowance from a token that
/// has neither. Bounds sit between the first version's cost and the new cost.
#[test]
fn fault_checks_read_less() {
    let w = World::new();
    let (_, _, id) = w.repo();
    let new = w.holder(10_000 * U, 0);
    w.set_time(START + 86_400);
    let offer = w.post(&new, U, 2_000 * U);
    let buyer = w.holder(0, 10 * U);
    let sell = cpu(&w.env, || w.client().sell(&buyer, &offer, &(10 * U), &buyer));
    let roll = cpu(&w.env, || w.client().roll(&id, &offer, &(100 * U)));
    // First version: 1,593,530 and 1,534,820.
    assert!(sell < 1_570_000, "sell {sell}");
    assert!(roll < 1_480_000, "roll {roll}");

    let s = Spiko::new();
    let (_, _, rid) = s.repo();
    let view = cpu(&s.w.env, || s.w.client().delivery_status(&rid));
    // First version: 1,441,878, two failing reads of a token that has neither.
    assert!(view < 1_000_000, "delivery_status {view}");
}

#[test]
fn counts_follow_the_ids() {
    let w = World::new();
    let c = w.client();
    assert_eq!((c.offer_count(), c.repo_count()), (0, 0));
    let (lender, _, _) = w.repo();
    assert_eq!((c.offer_count(), c.repo_count()), (1, 1));
    for _ in 0..55 {
        w.post(&lender, U, U);
    }
    assert_eq!(c.offer_count(), 56);
    // The newest ids are one read away, however many offers there are.
    let last = c.offers(&(c.offer_count() - 1), &PAGE);
    assert_eq!(last.len(), 2);
    assert_eq!(last.last().unwrap().id, 56);
    assert_eq!(c.repos(&c.repo_count(), &PAGE).len(), 1);
}
