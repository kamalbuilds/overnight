//! Changes in the second version: cheaper lender reads, counters, and the checks that a cancel leaves the approval alone and that cancel-then-lower is the safe order.
use super::signed::Spiko;
use super::*;

/// CPU instructions of the one call `f` makes, from a fresh budget.
fn cpu<T>(env: &Env, f: impl FnOnce() -> T) -> u64 {
    let mut budget = env.cost_estimate().budget();
    budget.reset_default();
    f();
    budget.cpu_instruction_cost()
}

/// An honest lender who trims the approval to the units its repo needs and then
/// cancels the rest of the offer is not at fault when the buy back comes. A cancel
/// that also lowered the approval would take it to zero and mark the lender at
/// fault, and a sale before the cancel must not stop the cancel.
#[test]
fn trimming_the_approval_and_cancelling_does_not_fault_the_lender() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let seller = w.holder(100 * U, 1_000 * U);
    let offer = w.post(&lender, U, 1_000 * U);
    let id = w.client().sell(&seller, &offer, &(400 * U), &seller);
    w.share_token().approve(&lender, &w.desk, &(400 * U), &w.env.ledger().max_live_until_ledger());
    w.client().cancel_offer(&offer);
    assert_eq!(w.share_token().allowance(&lender, &w.desk), 400 * U);
    assert_eq!(w.client().repurchase(&id, &(500 * U)), RepoStatus::Repurchased);
    assert_eq!(w.share_token().balance(&seller), 1_000 * U);
}

/// The safe order is cancel first, then lower the approval. Once the offer is
/// cancelled no sale can land, so the approval can drop to the units of the open
/// repos and every buy back ends Repurchased.
#[test]
fn cancelling_first_then_lowering_the_approval_keeps_every_repo_whole() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let seller = w.holder(100 * U, 1_000 * U);
    let offer = w.post(&lender, U, 1_000 * U);
    let id = w.client().sell(&seller, &offer, &(400 * U), &seller);
    w.client().cancel_offer(&offer);
    assert_eq!(code(w.client().try_sell(&seller, &offer, &(400 * U), &seller)), Error::OfferClosed);
    w.share_token().approve(&lender, &w.desk, &(400 * U), &w.env.ledger().max_live_until_ledger());
    assert_eq!(w.client().repurchase(&id, &(500 * U)), RepoStatus::Repurchased);
    assert_eq!(w.share_token().balance(&seller), 1_000 * U);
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
