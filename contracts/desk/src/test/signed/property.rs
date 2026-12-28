//! Random sequences on Signed repos. Every request, delivery and claim is
//! predicted from the token's and permission manager's state beforehand.
use super::*;
use proptest::prelude::*;
use proptest::test_runner::{Config, RngAlgorithm, TestRng, TestRunner};
use std::{collections::BTreeMap, string::String, vec};

#[derive(Clone, Debug)]
pub enum Op {
    Post { lender: usize, units: i128 },
    Cancel { offer: u64 },
    Sell { seller: usize, offer: u64, units: i128 },
    Request { repo: u64, extra: i128 },
    Deliver { repo: u64 },
    Claim { repo: u64 },
    Close { repo: u64 },
    Withdraw { who: usize },
    Advance { secs: u64 },
    Allow { who: usize, on: bool },
    Pause { on: bool },
    Move { who: usize, units: i128 },
    CashLine { lender: usize, on: bool },
}

pub fn op() -> impl Strategy<Value = Op> {
    let who = 0usize..2;
    let id = 0u64..6;
    let units = (1i128..600).prop_map(|u| u * 100_000 + 7);
    prop_oneof![
        4 => (who.clone(), units.clone()).prop_map(|(lender, units)| Op::Post { lender, units }),
        1 => id.clone().prop_map(|offer| Op::Cancel { offer }),
        6 => (who.clone(), id.clone(), units.clone())
            .prop_map(|(seller, offer, units)| Op::Sell { seller, offer, units }),
        6 => (id.clone(), prop_oneof![1 => Just(-1i128), 8 => 0i128..U])
            .prop_map(|(repo, extra)| Op::Request { repo, extra }),
        6 => id.clone().prop_map(|repo| Op::Deliver { repo }),
        5 => id.clone().prop_map(|repo| Op::Claim { repo }),
        3 => id.clone().prop_map(|repo| Op::Close { repo }),
        1 => (0usize..4).prop_map(|who| Op::Withdraw { who }),
        4 => prop_oneof![4 => 0u64..(2 * 86_400), 1 => Just(9 * 86_400u64)]
            .prop_map(|secs| Op::Advance { secs }),
        3 => (0usize..4, prop_oneof![1 => Just(false), 3 => Just(true)])
            .prop_map(|(who, on)| Op::Allow { who, on }),
        2 => prop_oneof![1 => Just(true), 3 => Just(false)].prop_map(|on| Op::Pause { on }),
        2 => (0usize..4, units).prop_map(|(who, units)| Op::Move { who, units }),
        1 => (who, any::<bool>()).prop_map(|(lender, on)| Op::CashLine { lender, on }),
    ]
}

pub struct Sim {
    pub s: Spiko,
    pub lenders: [Address; 2],
    pub sellers: [Address; 2],
    pub sink: Address,
    pub offers: u64,
    pub repos: u64,
    pub statuses: BTreeMap<u64, RepoStatus>,
    pub paused: bool,
}

impl Sim {
    pub fn new() -> Sim {
        let s = Spiko::new();
        let lenders = [s.holder(100_000 * U, 0), s.holder(100_000 * U, 0)];
        let sellers = [
            s.holder(5_000 * U, 5_000 * 100_000),
            s.holder(5_000 * U, 5_000 * 100_000),
        ];
        let sink = s.holder(0, 0);
        Sim {
            s,
            lenders,
            sellers,
            sink,
            offers: 0,
            repos: 0,
            statuses: BTreeMap::new(),
            paused: false,
        }
    }

    fn who(&self, i: usize) -> &Address {
        [&self.lenders[0], &self.lenders[1], &self.sellers[0], &self.sellers[1]][i]
    }

    fn allowed(&self, who: &Address) -> bool {
        let env = &self.s.w.env;
        let has: Option<u32> = env.invoke_contract(
            &self.s.manager,
            &Symbol::new(env, "has_role"),
            soroban_sdk::vec![env, who.into_val(env), Symbol::new(env, "WLISTED").into_val(env)],
        );
        has.is_some()
    }

    pub fn repo_id(&self, pick: u64) -> Option<u64> {
        (self.repos > 0).then(|| self.repos - pick % self.repos)
    }
    pub fn offer_id(&self, pick: u64) -> Option<u64> {
        (self.offers > 0).then(|| self.offers - pick % self.offers)
    }

    pub fn apply(&mut self, op: &Op, seen: &mut BTreeMap<String, u32>) {
        let mut hit = |k: &str| *seen.entry(k.into()).or_insert(0) += 1;
        let w = &self.s.w;
        let c = w.client();
        let now = w.now();
        match *op {
            Op::Post { lender, units } => {
                let mut terms = self.s.terms(units);
                terms.term_secs = 3 * 86_400;
                terms.expires_at = now + 4 * 86_400;
                if c.try_post_signed_offer(&self.lenders[lender], &self.s.token, &86_400, &terms)
                    .is_ok()
                {
                    self.offers += 1;
                }
            }
            Op::Cancel { offer } => {
                if let Some(id) = self.offer_id(offer) {
                    let _ = c.try_cancel_offer(&id);
                }
            }
            Op::Sell { seller, offer, units } => {
                if let Some(id) = self.offer_id(offer) {
                    let units = units.min(c.offer(&id).units_left.max(1));
                    let s = &self.sellers[seller];
                    if c.try_sell(s, &id, &units, s).is_ok() {
                        self.repos += 1;
                        assert!(self.s.shares().balance(s) >= 1);
                        hit("sell");
                    }
                }
            }
            Op::Request { repo, extra } => {
                if let Some(id) = self.repo_id(repo) {
                    let r = c.repo(&id);
                    let owed = if r.status == RepoStatus::Open {
                        let billed = (now - r.opened_at).max(86_400) as i128;
                        r.cash + (r.cash * 500 * billed + YEAR - 1) / YEAR
                    } else {
                        0
                    };
                    let max_pay = owed + extra;
                    let want = r.status == RepoStatus::Open
                        && now <= r.grace_ends_at
                        && extra >= 0
                        && w.cash_token().balance(&r.seller) >= max_pay;
                    let got = c.try_request_return(&id, &max_pay);
                    assert_eq!(got.is_ok(), want, "request {:?} extra {}", r, extra);
                    if want {
                        assert_eq!(c.repo(&id).owed, owed);
                        hit("request");
                    }
                }
            }
            Op::Deliver { repo } => {
                if let Some(id) = self.repo_id(repo) {
                    let r = c.repo(&id);
                    // I5: the lender's cash line plays no part.
                    let want = r.status == RepoStatus::Returning
                        && !self.paused
                        && self.allowed(&r.lender)
                        && self.allowed(&r.seller)
                        && self.s.shares().balance(&r.lender) >= r.units;
                    if want && now > r.deliver_by {
                        hit("late deliver");
                    }
                    let lender_cash = w.entry(&r.lender, &w.cash_asset).flags == AUTHORIZED;
                    assert_eq!(c.try_deliver(&id).is_ok(), want, "deliver {:?}", r);
                    if want {
                        hit("deliver");
                        if !lender_cash {
                            hit("deliver with lender cash line broken");
                        }
                    }
                }
            }
            Op::Claim { repo } => {
                if let Some(id) = self.repo_id(repo) {
                    let r = c.repo(&id);
                    // I4: never inside the delivery window (which never ends
                    // before maturity), never for a seller who cannot receive.
                    assert!(r.status != RepoStatus::Returning || r.deliver_by > r.matures_at);
                    let due = r.status == RepoStatus::Returning && now > r.deliver_by;
                    let receives = !self.paused
                        && self.allowed(&r.seller)
                        && self.s.shares().balance(&r.seller) >= 1;
                    assert_eq!(c.try_claim_failed(&id).is_ok(), due && receives, "claim {:?}", r);
                    if due {
                        hit(if receives { "claim paid" } else { "claim refused" });
                    }
                }
            }
            Op::Close { repo } => {
                if let Some(id) = self.repo_id(repo) {
                    let r = c.repo(&id);
                    let default = r.status == RepoStatus::Open && now > r.grace_ends_at;
                    let unwind = r.status == RepoStatus::Returning && now > r.deliver_by + CLAIM_SECS;
                    assert_eq!(c.try_close_default(&id).is_ok(), default || unwind);
                    if default {
                        hit("default");
                    }
                    if unwind {
                        hit("unwind");
                    }
                }
            }
            Op::Withdraw { who } => {
                let _ = c.try_withdraw(self.who(who));
            }
            Op::Advance { secs } => w.set_time(now + secs),
            Op::Allow { who, on } => self.s.allow(self.who(who), on),
            Op::Pause { on } => {
                if on != self.paused {
                    self.s.pause(on);
                    self.paused = on;
                }
            }
            Op::Move { who, units } => {
                let from = self.who(who);
                let units = units.min(self.s.shares().balance(from));
                let _ = self.s.shares().try_transfer(from, &self.sink, &units);
            }
            Op::CashLine { lender, on } => {
                StellarAssetClient::new(&w.env, &w.cash)
                    .set_authorized(&self.lenders[lender], &on);
            }
        }
    }

    pub fn invariants(&mut self) {
        let w = &self.s.w;
        let c = w.client();
        let mut owed_to_someone = 0;
        for id in 1..=self.offers {
            let o = c.offer(&id);
            owed_to_someone += o.cash_left + o.bond_left;
        }
        for id in 1..=self.repos {
            let r = c.repo(&id);
            match r.status {
                RepoStatus::Open => owed_to_someone += r.bond,
                RepoStatus::Returning => owed_to_someone += r.bond + r.owed,
                _ => {}
            }
            if let Some(before) = self.statuses.insert(id, r.status) {
                let allowed = before == r.status
                    || before == RepoStatus::Open
                    || (before == RepoStatus::Returning && r.status != RepoStatus::Open);
                assert!(allowed, "I3 {:?} -> {:?}", before, r);
            }
        }
        for who in self.lenders.iter().chain(self.sellers.iter()) {
            owed_to_someone += c.credit(who);
        }
        assert_eq!(w.desk_cash(), owed_to_someone, "I1");
        assert_eq!(self.s.shares().balance(&w.desk), 0, "I2");
    }
}

/// Every case opens with one repo left Returning past its claim window. Random
/// draws reach that state too rarely to rely on, and the ops that follow then
/// run against an Unwound repo.
const UNWIND: [Op; 5] = [
    Op::Post {
        lender: 0,
        units: 100 * 100_000 + 7,
    },
    Op::Sell {
        seller: 0,
        offer: 0,
        units: 100 * 100_000 + 7,
    },
    Op::Request { repo: 0, extra: 0 },
    Op::Advance { secs: 30 * 86_400 },
    Op::Close { repo: 0 },
];

#[test]
fn random_signed_sequences_hold_the_invariants() {
    let seen = std::cell::RefCell::new(BTreeMap::new());
    // Fixed seed: every run plays the same sequences, so the coverage asserts
    // below cannot fail by luck.
    let config = Config {
        cases: 120,
        failure_persistence: None,
        ..Config::default()
    };
    let rng = TestRng::from_seed(RngAlgorithm::ChaCha, &[1; 32]);
    let mut runner = TestRunner::new_with_rng(config, rng);
    runner
        .run(&prop::collection::vec(op(), 20..80), |ops| {
            let mut sim = Sim::new();
            for op in UNWIND.iter().chain(&ops) {
                sim.apply(op, &mut seen.borrow_mut());
                sim.invariants();
            }
            Ok(())
        })
        .unwrap();
    let seen = seen.into_inner();
    std::println!("signed outcomes: {:#?}", seen);
    for k in [
        "sell",
        "request",
        "deliver",
        "deliver with lender cash line broken",
        "late deliver",
        "claim paid",
        "claim refused",
        "default",
        "unwind",
    ] {
        assert!(seen.get(k).copied().unwrap_or(0) > 0, "never reached: {}", k);
    }
}
