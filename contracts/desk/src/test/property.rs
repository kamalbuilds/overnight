//! Random operation sequences against I1..I5. Before every repurchase the
//! outcome is predicted from raw ledger state, so a bond paid while the lender
//! could deliver (I4) or a refused repurchase that should pass (I5) both fail.
use super::*;
use proptest::prelude::*;
use proptest::test_runner::{Config, RngAlgorithm, TestRng, TestRunner};
use std::{collections::BTreeMap, vec};

#[derive(Clone, Debug)]
pub enum Op {
    Post { lender: usize, price_bps: i128, units: i128, min: i128 },
    Cancel { offer: u64 },
    Sell { seller: usize, offer: u64, units: i128 },
    Repurchase { repo: u64, extra: i128 },
    Roll { repo: u64, offer: u64, max: i128 },
    Close { repo: u64 },
    Withdraw { who: usize },
    Advance { secs: u64 },
    LenderAuth { lender: usize, on: bool },
    SellerAuth { seller: usize, on: bool },
    LenderAllowance { lender: usize, units: i128 },
    LenderLock { lender: usize, units: i128 },
    LenderGift { lender: usize, units: i128 },
    LenderDump { lender: usize, units: i128 },
    Clawback { lender: usize, units: i128 },
    CashLine { lender: usize, on: bool },
    SellerRoom { seller: usize, units: i128 },
}

pub fn op() -> impl Strategy<Value = Op> {
    let who = 0usize..2;
    let id = 0u64..12;
    let units = (1i128..600).prop_map(|u| u * U + 1_234_567);
    prop_oneof![
        5 => (who.clone(), 9_800i128..10_200, units.clone(), 1i128..50)
            .prop_map(|(lender, price_bps, units, m)| Op::Post { lender, price_bps, units, min: m * U }),
        1 => id.clone().prop_map(|offer| Op::Cancel { offer }),
        6 => (who.clone(), id.clone(), units.clone())
            .prop_map(|(seller, offer, units)| Op::Sell { seller, offer, units }),
        6 => (id.clone(), prop_oneof![1 => Just(-1i128), 8 => 0i128..(2 * U)])
            .prop_map(|(repo, extra)| Op::Repurchase { repo, extra }),
        4 => (id.clone(), id.clone(), 0i128..(300 * U))
            .prop_map(|(repo, offer, max)| Op::Roll { repo, offer, max }),
        2 => id.clone().prop_map(|repo| Op::Close { repo }),
        1 => (0usize..4).prop_map(|who| Op::Withdraw { who }),
        3 => (0u64..(3 * 86_400)).prop_map(|secs| Op::Advance { secs }),
        1 => (who.clone(), any::<bool>()).prop_map(|(lender, on)| Op::LenderAuth { lender, on }),
        1 => (who.clone(), any::<bool>()).prop_map(|(seller, on)| Op::SellerAuth { seller, on }),
        1 => (who.clone(), 0i128..3_000).prop_map(|(lender, u)| Op::LenderAllowance { lender, units: u * U }),
        2 => (who.clone(), 0i128..1_000).prop_map(|(lender, u)| Op::LenderLock { lender, units: u * U }),
        1 => (who.clone(), 1i128..500).prop_map(|(lender, u)| Op::LenderGift { lender, units: u * U }),
        1 => (who.clone(), units.clone()).prop_map(|(lender, units)| Op::LenderDump { lender, units }),
        1 => (who.clone(), units).prop_map(|(lender, units)| Op::Clawback { lender, units }),
        1 => (who.clone(), any::<bool>()).prop_map(|(lender, on)| Op::CashLine { lender, on }),
        2 => (who, 0i128..800).prop_map(|(seller, u)| Op::SellerRoom { seller, units: u * U }),
    ]
}

pub struct Sim {
    pub w: World,
    pub lenders: [Address; 2],
    pub sellers: [Address; 2],
    pub sink: Address,
    pub offers: u64,
    pub repos: u64,
    pub statuses: BTreeMap<u64, RepoStatus>,
}

fn selling(tl: &xdr::TrustLineEntry) -> i128 {
    match &tl.ext {
        xdr::TrustLineEntryExt::V1(v) => v.liabilities.selling as i128,
        _ => 0,
    }
}

fn buying(tl: &xdr::TrustLineEntry) -> i128 {
    match &tl.ext {
        xdr::TrustLineEntryExt::V1(v) => v.liabilities.buying as i128,
        _ => 0,
    }
}

impl Sim {
    pub fn new() -> Sim {
        let w = World::new();
        let lenders = [w.holder(100_000 * U, 0), w.holder(100_000 * U, 0)];
        let sellers = [
            w.holder(2_000 * U, 5_000 * U),
            w.holder(2_000 * U, 5_000 * U),
        ];
        let sink = w.holder(0, 0);
        Sim {
            w,
            lenders,
            sellers,
            sink,
            offers: 0,
            repos: 0,
            statuses: BTreeMap::new(),
        }
    }

    /// The exact outcome `repurchase` must have, from raw ledger state.
    fn predict(&self, r: &Repo, max_pay: i128) -> Result<RepoStatus, Option<Error>> {
        let w = &self.w;
        if r.status != RepoStatus::Open {
            return Err(Some(Error::RepoNotOpen));
        }
        if w.now() > r.grace_ends_at {
            return Err(Some(Error::GraceExpired));
        }
        let lender = w.entry(&r.lender, &w.share_asset);
        let gone = (lender.balance as i128) < r.units
            || w.share_token().allowance(&r.lender, &w.desk) < r.units;
        if !w.share_admin().authorized(&r.seller) && !gone {
            return Err(Some(Error::SellerCannotReceive));
        }
        if gone || !w.share_admin().authorized(&r.lender) {
            return Ok(RepoStatus::FailedDelivery);
        }
        let owed = expected_owed(r.cash, r.rate_bps as i128, (w.now() - r.opened_at) as i128);
        if max_pay < owed {
            return Err(Some(Error::MaxPayExceeded));
        }
        if lender.balance as i128 - selling(&lender) < r.units {
            return Ok(RepoStatus::FailedDelivery);
        }
        let seller = w.entry(&r.seller, &w.share_asset);
        if seller.limit as i128 - (seller.balance as i128) - buying(&seller) < r.units {
            return Err(Some(Error::ShareTransferFailed));
        }
        if w.cash_token().balance(&r.seller) < max_pay {
            return Err(None);
        }
        Ok(RepoStatus::Repurchased)
    }

    /// Recent ids, so most picks land on something still open.
    pub fn repo_id(&self, pick: u64) -> Option<u64> {
        (self.repos > 0).then(|| self.repos - pick % self.repos)
    }
    pub fn offer_id(&self, pick: u64) -> Option<u64> {
        (self.offers > 0).then(|| self.offers - pick % self.offers)
    }

    pub fn apply(&mut self, op: &Op, seen: &mut BTreeMap<std::string::String, u32>) {
        let mut hit = |k: std::string::String| *seen.entry(k).or_insert(0) += 1;
        let w = &self.w;
        let c = w.client();
        match *op {
            Op::Post { lender, price_bps, units, min } => {
                let r = c.try_post_offer(
                    &self.lenders[lender],
                    &w.share,
                    &(U * price_bps / 10_000),
                    &500,
                    &(3 * 86_400),
                    &86_400,
                    &200,
                    &min.min(units),
                    &units,
                    &(w.now() + 4 * 86_400),
                );
                if r.is_ok() {
                    self.offers += 1;
                }
            }
            Op::Cancel { offer } => {
                if let Some(id) = self.offer_id(offer) {
                    if c.try_cancel_offer(&id).is_ok() {
                        hit("cancel".into());
                    }
                }
            }
            Op::Sell { seller, offer, units } => {
                if let Some(id) = self.offer_id(offer) {
                    let units = units.min(c.offer(&id).units_left.max(1));
                    let s = &self.sellers[seller];
                    if c.try_sell(s, &id, &units, s).is_ok() {
                        self.repos += 1;
                        hit("sell".into());
                    }
                }
            }
            Op::Repurchase { repo, extra } => {
                if let Some(id) = self.repo_id(repo) {
                    let r = c.repo(&id);
                    let owed =
                        expected_owed(r.cash, r.rate_bps as i128, (w.now() - r.opened_at) as i128);
                    let max_pay = owed + extra;
                    let want = self.predict(&r, max_pay);
                    let lender_cash_ok = w.entry(&r.lender, &w.cash_asset).flags == AUTHORIZED;
                    let got = c.try_repurchase(&id, &max_pay);
                    match (&want, got) {
                        (Ok(s), Ok(Ok(g))) => assert_eq!(*s, g, "{:?}", r),
                        (Err(Some(e)), Err(Ok(g))) => assert_eq!(*e, g, "{:?}", r),
                        (Err(None), Err(_)) => {}
                        (want, got) => panic!("predicted {:?}, got {:?} for {:?}", want, got, r),
                    }
                    hit(std::format!("repurchase {:?}", want));
                    if want == Ok(RepoStatus::Repurchased) && !lender_cash_ok {
                        hit("repurchase with lender cash line broken".into());
                    }
                }
            }
            Op::Roll { repo, offer, max } => {
                if let (Some(id), Some(o)) = (self.repo_id(repo), self.offer_id(offer)) {
                    if c.try_roll(&id, &o, &max).is_ok() {
                        self.repos += 1;
                        hit("roll".into());
                    }
                }
            }
            Op::Close { repo } => {
                if let Some(id) = self.repo_id(repo) {
                    let r = c.repo(&id);
                    let ok = r.status == RepoStatus::Open && w.now() > r.grace_ends_at;
                    assert_eq!(c.try_close_default(&id).is_ok(), ok);
                    if ok {
                        hit("default".into());
                    }
                }
            }
            Op::Withdraw { who } => {
                let all = [&self.lenders[0], &self.lenders[1], &self.sellers[0], &self.sellers[1]];
                if c.try_withdraw(all[who]).is_ok() {
                    hit("withdraw".into());
                }
            }
            Op::Advance { secs } => w.set_time(w.now() + secs),
            Op::LenderAuth { lender, on } => {
                w.share_admin().set_authorized(&self.lenders[lender], &on)
            }
            Op::SellerAuth { seller, on } => {
                w.share_admin().set_authorized(&self.sellers[seller], &on)
            }
            Op::LenderAllowance { lender, units } => {
                w.share_token()
                    .approve(&self.lenders[lender], &w.desk, &units, &3_000_000)
            }
            Op::LenderLock { lender, units } => {
                let l = &self.lenders[lender];
                let balance = w.entry(l, &w.share_asset).balance;
                w.set_liabilities(l, &w.share_asset, 0, (units as i64).min(balance));
            }
            Op::LenderGift { lender, units } => {
                // Minting needs authorization; a frozen lender simply gets none.
                let _ = w.share_admin().try_mint(&self.lenders[lender], &units);
            }
            Op::LenderDump { lender, units } => {
                let l = &self.lenders[lender];
                let _ = w.share_token().try_transfer(l, &self.sink, &units);
            }
            Op::Clawback { lender, units } => {
                let _ = w.share_admin().try_clawback(&self.lenders[lender], &units);
            }
            Op::CashLine { lender, on } => {
                StellarAssetClient::new(&w.env, &w.cash)
                    .set_authorized(&self.lenders[lender], &on);
            }
            Op::SellerRoom { seller, units } => {
                let s = &self.sellers[seller];
                let tl = w.entry(s, &w.share_asset);
                // 0 stands for "no limit", so room is usually plentiful.
                let limit = if units >= 400 * U {
                    BIG
                } else {
                    tl.balance + buying(&tl) as i64 + units as i64
                };
                w.set_limit(s, &w.share_asset, limit);
            }
        }
    }

    pub fn invariants(&mut self) {
        let w = &self.w;
        let c = w.client();
        let mut owed_to_someone = 0;
        for id in 1..=self.offers {
            let o = c.offer(&id);
            assert!(o.cash_left >= 0 && o.bond_left >= 0 && o.units_left >= 0);
            owed_to_someone += o.cash_left + o.bond_left;
        }
        for id in 1..=self.repos {
            let r = c.repo(&id);
            if r.status == RepoStatus::Open {
                owed_to_someone += r.bond;
            }
            // I3: a status never changes once it has left Open.
            let before = self.statuses.insert(id, r.status);
            if let Some(before) = before {
                assert!(before == RepoStatus::Open || before == r.status, "I3 {:?}", r);
            }
        }
        for who in self.lenders.iter().chain(self.sellers.iter()) {
            owed_to_someone += c.credit(who);
        }
        assert_eq!(w.desk_cash(), owed_to_someone, "I1");
        assert_eq!(w.share_token().balance(&w.desk), 0, "I2");
        assert!(!w.share_admin().authorized(&w.desk), "I2");
    }
}

#[test]
fn random_operation_sequences_hold_the_invariants() {
    let seen = std::cell::RefCell::new(BTreeMap::new());
    // Fixed seed: every run plays the same sequences, so the coverage asserts
    // below cannot fail by luck.
    let config = Config {
        cases: 400,
        failure_persistence: None,
        ..Config::default()
    };
    let rng = TestRng::from_seed(RngAlgorithm::ChaCha, &[1; 32]);
    let mut runner = TestRunner::new_with_rng(config, rng);
    runner
        .run(&prop::collection::vec(op(), 20..90), |ops| {
            let mut sim = Sim::new();
            for op in &ops {
                sim.apply(op, &mut seen.borrow_mut());
                sim.invariants();
            }
            Ok(())
        })
        .unwrap();
    let seen = seen.into_inner();
    std::println!("outcomes: {:#?}", seen);
    // A property test that never reaches a branch proves nothing about it.
    for k in [
        "sell",
        "roll",
        "default",
        "cancel",
        "withdraw",
        "repurchase Ok(Repurchased)",
        "repurchase Ok(FailedDelivery)",
        "repurchase Err(Some(SellerCannotReceive))",
        "repurchase Err(Some(ShareTransferFailed))",
        "repurchase Err(Some(GraceExpired))",
        "repurchase Err(Some(MaxPayExceeded))",
        "repurchase with lender cash line broken",
    ] {
        assert!(seen.get(k).copied().unwrap_or(0) > 0, "never reached: {}", k);
    }
}
