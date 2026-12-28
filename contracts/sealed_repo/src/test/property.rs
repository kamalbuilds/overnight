//! Random calls at random times on one repo. A plain model with readable amounts
//! predicts every result and every balance.
use super::*;
use proptest::prelude::*;
use proptest::test_runner::{Config, RngAlgorithm, TestRng, TestRunner};
use std::{cell::RefCell, collections::BTreeMap, vec};

#[derive(Clone, Debug)]
enum Op {
    Fund,
    Open,
    Request { off: i8 },
    Deliver,
    Claim,
    Default,
    Unwind { off: i8 },
    Cancel,
    Collect,
    Wait { secs: u64 },
    Allow { seller: bool, on: bool },
    Move,
}

fn op() -> impl Strategy<Value = Op> {
    let off = || prop_oneof![4 => Just(0i8), 1 => Just(-1), 1 => Just(1)];
    prop_oneof![
        2 => Just(Op::Fund),
        2 => Just(Op::Open),
        4 => off().prop_map(|off| Op::Request { off }),
        2 => Just(Op::Deliver),
        2 => Just(Op::Claim),
        2 => Just(Op::Default),
        2 => off().prop_map(|off| Op::Unwind { off }),
        1 => Just(Op::Cancel),
        3 => Just(Op::Collect),
        4 => prop_oneof![3 => 0..(30 * HOUR), 1 => Just(8 * 24 * HOUR)].prop_map(|secs| Op::Wait { secs }),
        2 => (any::<bool>(), any::<bool>()).prop_map(|(seller, on)| Op::Allow { seller, on }),
        1 => Just(Op::Move),
    ]
}

struct Sim {
    w: World,
    id: Address,
    status: Status,
    /// Spendable amounts: seller, lender, repo.
    cash: [u128; 3],
    shares: [i128; 2],
    allowed: [bool; 2],
    matures: u64,
    deliver_by: u64,
}

impl Sim {
    fn new() -> Sim {
        let w = World::new();
        let id = w.created();
        Sim {
            w,
            id,
            status: Status::Created,
            cash: [PURSE, PURSE, 0],
            shares: [10 * LOT; 2],
            allowed: [true; 2],
            matures: 0,
            deliver_by: 0,
        }
    }

    fn apply(&mut self, op: &Op, seen: &mut BTreeMap<&'static str, u32>) {
        let w = &self.w;
        let r = w.repo(&self.id);
        let now = w.now();
        let both = self.allowed[0] && self.allowed[1];
        let agreed = |off: i8| (BUY_BACK as i128 + off as i128) as u128;
        let (name, want, got) = match *op {
            Op::Fund => {
                let want = self.status == Status::Created;
                let got = r.try_fund(&w.pay(&w.lender, STAKE)).is_ok();
                if want {
                    self.status = Status::Funded;
                    self.cash[1] -= STAKE;
                    self.cash[2] += STAKE;
                }
                ("fund", want, got)
            }
            Op::Open => {
                let want = self.status == Status::Funded && now <= START + HOUR && both && self.shares[0] > LOT;
                let got = r.try_open(&w.pay(&w.lender, LENT), &w.note(BUY_BACK), &w.note(BUY_BACK)).is_ok();
                if want {
                    w.token().merge(&w.seller);
                    self.status = Status::Open;
                    self.cash[1] -= LENT;
                    self.cash[0] += LENT;
                    self.shares = [self.shares[0] - LOT, self.shares[1] + LOT];
                    self.matures = now + 24 * HOUR;
                }
                ("open", want, got)
            }
            Op::Request { off } => {
                let want = self.status == Status::Open && now <= self.matures + 2 * HOUR && off == 0;
                let got = r.try_request_return(&w.pay(&w.seller, agreed(off))).is_ok();
                if want {
                    self.status = Status::Returning;
                    self.cash[0] -= BUY_BACK;
                    self.cash[2] += BUY_BACK;
                    self.deliver_by = now.max(self.matures) + 3 * HOUR;
                }
                ("request", want, got)
            }
            Op::Deliver => {
                let want = self.status == Status::Returning && both && self.shares[1] >= LOT;
                let got = r.try_deliver().is_ok();
                if want {
                    self.status = Status::Repurchased;
                    self.shares = [self.shares[0] + LOT, self.shares[1] - LOT];
                }
                ("deliver", want, got)
            }
            Op::Claim => {
                let want = self.status == Status::Returning
                    && now > self.deliver_by
                    && self.allowed[0]
                    && self.shares[0] > 0;
                let got = r.try_claim_failed().is_ok();
                if want {
                    self.status = Status::FailedDelivery;
                }
                ("claim", want, got)
            }
            Op::Default => {
                let want = self.status == Status::Open && now > self.matures + 2 * HOUR;
                let got = r.try_close_default().is_ok();
                if want {
                    self.status = Status::Defaulted;
                }
                ("default", want, got)
            }
            Op::Unwind { off } => {
                let want = self.status == Status::Returning && now > self.deliver_by + CLAIM_SECS && off == 0;
                let got = r.try_unwind(&w.pay(&self.id, agreed(off))).is_ok();
                if want {
                    w.token().merge(&w.seller);
                    self.status = Status::Unwound;
                    self.cash[2] -= BUY_BACK;
                    self.cash[0] += BUY_BACK;
                }
                ("unwind", want, got)
            }
            Op::Cancel => {
                let want = self.status == Status::Funded;
                let got = r.try_cancel().is_ok();
                if want {
                    self.status = Status::Cancelled;
                }
                ("cancel", want, got)
            }
            Op::Collect => {
                let to = match self.status {
                    Status::FailedDelivery => Some(0),
                    Status::Repurchased | Status::Defaulted | Status::Unwound | Status::Cancelled => Some(1),
                    _ => None,
                };
                let all = self.cash[2];
                let got = r.try_collect(&w.pay(&self.id, all)).is_ok();
                if let Some(to) = to {
                    w.token().merge([&w.seller, &w.lender][to]);
                    self.cash[2] = 0;
                    self.cash[to] += all;
                }
                ("collect", to.is_some(), got)
            }
            Op::Wait { secs } => return w.set_time(now + secs),
            Op::Allow { seller, on } => {
                let i = usize::from(!seller);
                if self.allowed[i] != on {
                    w.allow([&w.seller, &w.lender][i], on);
                    self.allowed[i] = on;
                }
                return;
            }
            // The lender sells the shares on, all it holds.
            Op::Move => {
                if both && self.shares[1] > 0 {
                    w.share().transfer(&w.lender, &w.seller, &self.shares[1]);
                    self.shares = [self.shares[0] + self.shares[1], 0];
                }
                return;
            }
        };
        assert_eq!(got, want, "{op:?} in {:?}", self.status);
        if want {
            *seen.entry(name).or_insert(0) += 1;
        }
    }

    fn invariants(&self) {
        let w = &self.w;
        assert_eq!(w.repo(&self.id).repo().status, self.status);
        w.holds(&w.seller, self.cash[0], 0);
        w.holds(&w.lender, self.cash[1], 0);
        // A bond waits unmerged until the repo changes state.
        let waiting = matches!(self.status, Status::Funded | Status::Open);
        let (spend, wait) = if waiting { (0, self.cash[2]) } else { (self.cash[2], 0) };
        w.holds(&self.id, spend, wait);
        assert_eq!(self.cash.iter().sum::<u128>(), 2 * PURSE);
        assert_eq!([w.share().balance(&w.seller), w.share().balance(&w.lender)], self.shares);
        assert_eq!(w.share().balance(&self.id), 0);
    }
}

#[test]
fn random_sequences_match_a_model_with_readable_amounts() {
    let config = Config { cases: 96, failure_persistence: None, ..Config::default() };
    let rng = TestRng::from_seed(RngAlgorithm::ChaCha, &[7; 32]);
    let seen = RefCell::new(BTreeMap::new());
    TestRunner::new_with_rng(config, rng)
        .run(&(0usize..4, proptest::collection::vec(op(), 1..24)), |(ahead, ops)| {
            let mut sim = Sim::new();
            // Most sequences start from an open repo, so that late states are reached.
            let start = [Op::Fund, Op::Open, Op::Request { off: 0 }];
            for op in start.iter().take(ahead).chain(&ops) {
                sim.apply(op, &mut seen.borrow_mut());
                sim.invariants();
            }
            Ok(())
        })
        .unwrap();
    let seen = seen.into_inner();
    std::println!("sealed outcomes: {seen:#?}");
    for k in ["fund", "open", "request", "deliver", "claim", "default", "unwind", "cancel", "collect"] {
        assert!(seen.get(k).copied().unwrap_or(0) > 0, "never reached: {k}");
    }
}
