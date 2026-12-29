//! Tests run against the real Stellar Asset Contract. Users are classic
//! accounts with real trustline entries, so authorization, clawback, limits and
//! DEX liabilities behave as they do on the network.
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, IssuerFlags, Ledger, StellarAssetIssuer},
    token::{StellarAssetClient, TokenClient},
    xdr, Env, TryFromVal,
};
use std::{rc::Rc, string::ToString, vec::Vec as StdVec};

pub const U: i128 = UNIT;
const START: u64 = 1_000_000;
pub const AUTHORIZED: u32 = 1;
const CLAWBACK: u32 = 4;
pub const BIG: i64 = i64::MAX;

pub struct World {
    pub env: Env,
    pub desk: Address,
    pub cash: Address,
    pub share: Address,
    pub cash_asset: xdr::Asset,
    pub share_asset: xdr::Asset,
}

fn ledger(env: &Env) {
    env.ledger().with_mut(|l| {
        l.timestamp = START;
        l.sequence_number = 1_000;
        l.max_entry_ttl = 3_110_400;
        l.min_persistent_entry_ttl = 3_000_000;
        l.min_temp_entry_ttl = 16;
    });
}

fn account_id(a: &Address) -> xdr::AccountId {
    match xdr::ScAddress::from(a) {
        xdr::ScAddress::Account(id) => id,
        _ => panic!("not an account"),
    }
}

fn trustline_asset(a: &xdr::Asset) -> xdr::TrustLineAsset {
    match a {
        xdr::Asset::CreditAlphanum4(x) => xdr::TrustLineAsset::CreditAlphanum4(x.clone()),
        _ => panic!("unexpected asset"),
    }
}

impl World {
    pub fn new() -> World {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        ledger(&env);
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let cash_sac = env.register_stellar_asset_contract_v2(admin.clone());
        // Circle can freeze a USDC trustline, so the tests can too.
        cash_sac.issuer().set_flag(IssuerFlags::RevocableFlag);
        let share_sac = env.register_stellar_asset_contract_v2(admin);
        let issuer: StellarAssetIssuer = share_sac.issuer();
        issuer.set_flag(IssuerFlags::RequiredFlag);
        issuer.set_flag(IssuerFlags::RevocableFlag);
        issuer.set_flag(IssuerFlags::ClawbackEnabledFlag);
        let desk = env.register(Desk, (cash_sac.address(),));
        World {
            desk,
            cash: cash_sac.address(),
            share: share_sac.address(),
            cash_asset: cash_sac.asset(),
            share_asset: share_sac.asset(),
            env,
        }
    }

    pub fn client(&self) -> DeskClient<'_> {
        DeskClient::new(&self.env, &self.desk)
    }
    pub fn cash_token(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.cash)
    }
    pub fn share_token(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.share)
    }
    pub fn share_admin(&self) -> StellarAssetClient<'_> {
        StellarAssetClient::new(&self.env, &self.share)
    }
    pub fn now(&self) -> u64 {
        self.env.ledger().timestamp()
    }
    pub fn set_time(&self, t: u64) {
        self.env.ledger().with_mut(|l| l.timestamp = t);
    }

    fn put(&self, key: xdr::LedgerKey, data: xdr::LedgerEntryData) {
        let entry = xdr::LedgerEntry {
            last_modified_ledger_seq: 0,
            data,
            ext: xdr::LedgerEntryExt::V0,
        };
        self.env
            .host()
            .add_ledger_entry(&Rc::new(key), &Rc::new(entry), None)
            .unwrap();
    }

    /// A classic account with no trustlines.
    pub fn account(&self) -> Address {
        let generated = Address::generate(&self.env);
        let bytes = match xdr::ScAddress::from(&generated) {
            xdr::ScAddress::Contract(id) => id.0 .0,
            _ => unreachable!(),
        };
        let id = xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256(bytes)));
        self.put(
            xdr::LedgerKey::Account(xdr::LedgerKeyAccount {
                account_id: id.clone(),
            }),
            xdr::LedgerEntryData::Account(xdr::AccountEntry {
                account_id: id.clone(),
                balance: 1_000_000_000,
                seq_num: xdr::SequenceNumber(0),
                num_sub_entries: 2,
                inflation_dest: None,
                flags: 0,
                home_domain: Default::default(),
                thresholds: xdr::Thresholds([1, 0, 0, 0]),
                signers: Default::default(),
                ext: xdr::AccountEntryExt::V0,
            }),
        );
        Address::try_from_val(&self.env, &xdr::ScAddress::Account(id)).unwrap()
    }

    pub fn trustline_key(&self, who: &Address, asset: &xdr::Asset) -> xdr::LedgerKey {
        xdr::LedgerKey::Trustline(xdr::LedgerKeyTrustLine {
            account_id: account_id(who),
            asset: trustline_asset(asset),
        })
    }

    pub fn entry(&self, who: &Address, asset: &xdr::Asset) -> xdr::TrustLineEntry {
        let (entry, _) = self
            .env
            .host()
            .get_ledger_entry(&Rc::new(self.trustline_key(who, asset)))
            .unwrap()
            .unwrap();
        match &entry.data {
            xdr::LedgerEntryData::Trustline(t) => t.clone(),
            _ => panic!("not a trustline"),
        }
    }

    fn write_trustline(&self, who: &Address, asset: &xdr::Asset, tl: xdr::TrustLineEntry) {
        self.put(
            self.trustline_key(who, asset),
            xdr::LedgerEntryData::Trustline(tl),
        );
    }

    pub fn open_trustline(&self, who: &Address, asset: &xdr::Asset, flags: u32) {
        self.write_trustline(
            who,
            asset,
            xdr::TrustLineEntry {
                account_id: account_id(who),
                asset: trustline_asset(asset),
                balance: 0,
                limit: BIG,
                flags,
                ext: xdr::TrustLineEntryExt::V0,
            },
        );
    }

    pub fn set_limit(&self, who: &Address, asset: &xdr::Asset, limit: i64) {
        let mut tl = self.entry(who, asset);
        tl.limit = limit;
        self.write_trustline(who, asset, tl);
    }

    /// What an open classic DEX offer does to a trustline.
    pub fn set_liabilities(&self, who: &Address, asset: &xdr::Asset, buying: i64, selling: i64) {
        let mut tl = self.entry(who, asset);
        tl.ext = xdr::TrustLineEntryExt::V1(xdr::TrustLineEntryV1 {
            liabilities: xdr::Liabilities { buying, selling },
            ext: xdr::TrustLineEntryV1Ext::V0,
        });
        self.write_trustline(who, asset, tl);
    }

    /// An account with a cash trustline and balance, and an authorized share
    /// trustline with `shares`.
    pub fn holder(&self, cash: i128, shares: i128) -> Address {
        let who = self.account();
        self.open_trustline(&who, &self.cash_asset, AUTHORIZED);
        self.open_trustline(&who, &self.share_asset, CLAWBACK);
        self.share_admin().set_authorized(&who, &true);
        if cash > 0 {
            StellarAssetClient::new(&self.env, &self.cash).mint(&who, &cash);
        }
        if shares > 0 {
            self.share_admin().mint(&who, &shares);
        }
        who
    }

    /// Removes a ledger entry. The test host has no delete, so this rebuilds the
    /// environment from a snapshot without it. Addresses keep their value.
    pub fn without(self, key: xdr::LedgerKey, who: &[&Address]) -> (World, StdVec<Address>) {
        let mut snap = self.env.to_ledger_snapshot();
        let before = snap.ledger_entries.len();
        snap.ledger_entries.retain(|(k, _)| **k != key);
        assert_eq!(snap.ledger_entries.len(), before - 1, "entry was not there");
        let mut env = Env::from_ledger_snapshot(snap);
        env.set_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        let re = |a: &Address| Address::from_str(&env, &a.to_string().to_string());
        let (desk, cash, share) = (re(&self.desk), re(&self.cash), re(&self.share));
        // Native test contracts are not in the snapshot. Registering again keeps
        // persistent offers and repos; only the id counters restart.
        env.register_at(&desk, Desk, (cash.clone(),));
        let people = who.iter().map(|a| re(a)).collect();
        (
            World {
                desk,
                cash,
                share,
                cash_asset: self.cash_asset,
                share_asset: self.share_asset,
                env,
            },
            people,
        )
    }

    /// Price 1.00, 5% a year, 7 day term, 1 day grace, 2% bond.
    pub fn post(&self, lender: &Address, price: i128, units: i128) -> u64 {
        self.client().post_offer(
            lender,
            &self.share,
            &price,
            &500,
            &(7 * 86_400),
            &86_400,
            &200,
            &U,
            &units,
            &(self.now() + 86_400),
        )
    }

    /// A lender, a seller and one open repo of 1000 shares at 1.00.
    pub fn repo(&self) -> (Address, Address, u64) {
        let lender = self.holder(10_000 * U, 0);
        let seller = self.holder(100 * U, 1_000 * U);
        let offer = self.post(&lender, U, 1_000 * U);
        let id = self.client().sell(&seller, &offer, &(1_000 * U), &seller);
        (lender, seller, id)
    }

    pub fn desk_cash(&self) -> i128 {
        self.cash_token().balance(&self.desk)
    }

    pub fn assert_no_shares_in_desk(&self) {
        assert_eq!(self.share_token().balance(&self.desk), 0);
        assert!(!self.share_admin().authorized(&self.desk));
    }
}

fn code<T: std::fmt::Debug, C: std::fmt::Debug>(
    r: Result<Result<T, C>, Result<Error, soroban_sdk::InvokeError>>,
) -> Error {
    match r {
        Err(Ok(e)) => e,
        other => panic!("expected a desk error, got {:?}", other),
    }
}

/// The call must fail with this token contract error code.
fn token_code<T: std::fmt::Debug, C: std::fmt::Debug>(
    r: Result<Result<T, C>, Result<Error, soroban_sdk::InvokeError>>,
    want: u32,
) {
    match r {
        Err(Err(soroban_sdk::InvokeError::Contract(c))) => assert_eq!(c, want),
        other => panic!("expected token error {}, got {:?}", want, other),
    }
}

const CASH: i128 = 1_000 * U;
const BOND: i128 = 20 * U;
const WEEK: u64 = 7 * 86_400;

#[test]
fn post_offer_pulls_cash_and_bond_and_stacks_allowance() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    w.post(&lender, U, 1_000 * U);
    assert_eq!(w.desk_cash(), CASH + BOND);
    assert_eq!(w.share_token().allowance(&lender, &w.desk), 1_000 * U);
    let second = w.post(&lender, 2 * U, 10 * U);
    assert_eq!(second, 2);
    assert_eq!(w.share_token().allowance(&lender, &w.desk), 1_010 * U);
    assert_eq!(w.client().offer(&second).cash_left, 20 * U);
}

/// The approval must not depend on the exact ledger, or a signed one would stop
/// matching a ledger later.
#[test]
fn allowance_expiry_is_the_same_on_neighbouring_ledgers_and_outlives_any_repo() {
    let mut expiries = StdVec::new();
    for seq in [1_000u32, 1_001, 1_050] {
        let w = World::new();
        w.env.ledger().with_mut(|l| l.sequence_number = seq);
        let lender = w.holder(10_000 * U, 0);
        w.post(&lender, U, 10 * U);
        let (_, args) = approve_args(&w);
        expiries.push(args);
        assert!(args >= seq + 40 * 17_280);
        assert!(args <= w.env.ledger().max_live_until_ledger());
    }
    assert_eq!(expiries[0], expiries[1]);
    assert_eq!(expiries[0], expiries[2]);
}

fn approve_args(w: &World) -> (i128, u32) {
    use soroban_sdk::testutils::{AuthorizedFunction, AuthorizedInvocation};
    fn find(env: &Env, inv: &AuthorizedInvocation) -> Option<(i128, u32)> {
        if let AuthorizedFunction::Contract((_, f, args)) = &inv.function {
            if *f == soroban_sdk::Symbol::new(env, "approve") {
                return Some((
                    TryFromVal::try_from_val(env, &args.get(2).unwrap()).unwrap(),
                    TryFromVal::try_from_val(env, &args.get(3).unwrap()).unwrap(),
                ));
            }
        }
        inv.sub_invocations.iter().find_map(|s| find(env, s))
    }
    w.env
        .auths()
        .iter()
        .find_map(|(_, i)| find(&w.env, i))
        .expect("no approve in auth tree")
}

/// What the seller signs for the cash leg is `max_pay`, which does not change
/// between simulation and execution.
#[test]
fn repurchase_signature_covers_max_pay_not_the_moving_amount() {
    use soroban_sdk::testutils::AuthorizedFunction;
    let w = World::new();
    let (_, seller, id) = w.repo();
    w.set_time(START + 100);
    let max = CASH + 5 * U;
    w.client().repurchase(&id, &max);
    let auths = w.env.auths();
    let (who, root) = &auths[0];
    assert_eq!(*who, seller);
    let sub = &root.sub_invocations[0];
    match &sub.function {
        AuthorizedFunction::Contract((token, _, args)) => {
            assert_eq!(*token, w.cash);
            let amount: i128 = TryFromVal::try_from_val(&w.env, &args.get(2).unwrap()).unwrap();
            assert_eq!(amount, max);
        }
        other => panic!("{:?}", other),
    }
    assert_eq!(sub.sub_invocations.len(), 0);
}

#[test]
fn post_offer_rejects_each_bad_parameter() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let c = w.client();
    let t = w.now();
    let post = |price: i128, rate: u32, term: u64, grace: u64, bond: u32, min: i128, units: i128, exp: u64| {
        c.try_post_offer(&lender, &w.share, &price, &rate, &term, &grace, &bond, &min, &units, &exp)
    };
    let ok_term = 7 * 86_400;
    let e = t + 100;
    assert_eq!(code(post(0, 500, ok_term, 3600, 200, U, U, e)), Error::InvalidPrice);
    assert_eq!(code(post(-1, 500, ok_term, 3600, 200, U, U, e)), Error::InvalidPrice);
    assert_eq!(code(post(U, 10_001, ok_term, 3600, 200, U, U, e)), Error::InvalidRate);
    assert_eq!(code(post(U, 500, 3_599, 3600, 200, U, U, e)), Error::InvalidTerm);
    assert_eq!(code(post(U, 500, 30 * 86_400 + 1, 3600, 200, U, U, e)), Error::InvalidTerm);
    assert_eq!(code(post(U, 500, ok_term, 3_599, 200, U, U, e)), Error::InvalidGrace);
    assert_eq!(code(post(U, 500, ok_term, 3 * 86_400 + 1, 200, U, U, e)), Error::InvalidGrace);
    assert_eq!(code(post(U, 500, ok_term, 3600, 0, U, U, e)), Error::InvalidBond);
    assert_eq!(code(post(U, 500, ok_term, 3600, 5_001, U, U, e)), Error::InvalidBond);
    assert_eq!(code(post(U, 500, ok_term, 3600, 200, 0, U, e)), Error::InvalidUnits);
    assert_eq!(code(post(U, 500, ok_term, 3600, 200, U + 1, U, e)), Error::InvalidUnits);
    assert_eq!(code(post(U, 500, ok_term, 3600, 200, U, U, t)), Error::InvalidExpiry);
    assert_eq!(code(post(U, 500, ok_term, 3600, 200, U, U, t + 7 * 86_400 + 1)), Error::InvalidExpiry);
    assert_eq!(code(post(1, 500, ok_term, 3600, 200, 1, 1, e)), Error::TooSmall);
    assert_eq!(code(post(i128::MAX, 500, ok_term, 3600, 200, U, 2 * U, e)), Error::Overflow);
    assert_eq!(
        code(c.try_post_offer(&lender, &w.cash, &U, &500, &ok_term, &3600, &200, &U, &U, &e)),
        Error::BadAsset
    );
    // Both ends of every range are accepted.
    assert!(post(1_000 * U, 0, 3_600, 3_600, 1, U, U, t + 1).is_ok());
    assert!(post(U, 10_000, 30 * 86_400, 3 * 86_400, 5_000, U, U, t + 7 * 86_400).is_ok());
}

#[test]
fn lender_must_be_authorized_to_post() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    w.share_admin().set_authorized(&lender, &false);
    let post = |l: &Address| {
        w.client().try_post_offer(l, &w.share, &U, &500, &WEEK, &3600, &200, &U, &U, &(START + 100))
    };
    assert_eq!(code(post(&lender)), Error::LenderNotAuthorized);
    let stranger = w.account();
    assert_eq!(code(post(&stranger)), Error::LenderNotAuthorized);
    assert_eq!(w.desk_cash(), 0);
}

#[test]
fn cancel_refunds_what_is_unfilled_once() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let seller = w.holder(0, 1_000 * U);
    let offer = w.post(&lender, U, 1_000 * U);
    w.client().sell(&seller, &offer, &(400 * U), &seller);
    w.client().cancel_offer(&offer);
    assert_eq!(w.cash_token().balance(&lender), 10_000 * U - 400 * U - 8 * U);
    assert_eq!(w.desk_cash(), 8 * U);
    assert_eq!(code(w.client().try_cancel_offer(&offer)), Error::OfferClosed);
    assert_eq!(code(w.client().try_sell(&seller, &offer, &U, &seller)), Error::OfferClosed);
    assert_eq!(code(w.client().try_cancel_offer(&99)), Error::OfferNotFound);
}

#[test]
fn sell_moves_shares_to_lender_and_cash_to_the_payee() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let seller = w.holder(0, 1_000 * U);
    let supplier = w.holder(0, 0);
    let offer = w.post(&lender, U, 1_000 * U);
    let id = w.client().sell(&seller, &offer, &(1_000 * U), &supplier);
    assert_eq!(w.share_token().balance(&lender), 1_000 * U);
    assert_eq!(w.share_token().balance(&seller), 0);
    assert_eq!(w.cash_token().balance(&supplier), CASH);
    assert_eq!(w.cash_token().balance(&seller), 0);
    assert_eq!(w.desk_cash(), BOND);
    let r = w.client().repo(&id);
    assert_eq!(r.status, RepoStatus::Open);
    assert_eq!((r.cash, r.bond, r.opened_at), (CASH, BOND, START));
    assert_eq!(r.matures_at, START + WEEK);
    assert_eq!(r.grace_ends_at, START + WEEK + 86_400);
    w.assert_no_shares_in_desk();
}

#[test]
fn sell_guards() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 100 * U);
    let seller = w.holder(0, 1_000 * U);
    let offer = w.client().post_offer(
        &lender, &w.share, &U, &500, &WEEK, &3600, &200, &(10 * U), &(100 * U), &(START + 100),
    );
    let c = w.client();
    assert_eq!(code(c.try_sell(&lender, &offer, &(10 * U), &lender)), Error::BadParty);
    assert_eq!(code(c.try_sell(&seller, &offer, &(10 * U), &w.desk)), Error::BadParty);
    assert_eq!(code(c.try_sell(&seller, &offer, &0, &seller)), Error::InvalidUnits);
    assert_eq!(code(c.try_sell(&seller, &offer, &(101 * U), &seller)), Error::InsufficientUnits);
    assert_eq!(code(c.try_sell(&seller, &offer, &(10 * U - 1), &seller)), Error::BelowMinUnits);
    // Seller frozen, lender frozen, seller short of shares.
    w.share_admin().set_authorized(&seller, &false);
    token_code(c.try_sell(&seller, &offer, &(10 * U), &seller), 11);
    w.share_admin().set_authorized(&seller, &true);
    w.share_admin().set_authorized(&lender, &false);
    token_code(c.try_sell(&seller, &offer, &(10 * U), &seller), 11);
    w.share_admin().set_authorized(&lender, &true);
    let poor = w.holder(0, U);
    token_code(c.try_sell(&poor, &offer, &(10 * U), &poor), 10);
    assert_eq!(c.offer(&offer).units_left, 100 * U);

    // Expiry: fillable one second before, not at the second.
    w.set_time(START + 99);
    c.sell(&seller, &offer, &(95 * U), &seller);
    w.set_time(START + 100);
    assert_eq!(code(c.try_sell(&seller, &offer, &(5 * U), &seller)), Error::OfferExpired);
    w.set_time(START + 99);
    // The remainder is below min_units and empties the offer.
    c.sell(&seller, &offer, &(5 * U), &seller);
    assert_eq!(c.offer(&offer).units_left, 0);
}

#[test]
fn rounding_dust_of_a_filled_offer_goes_back_to_the_lender() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let seller = w.holder(0, 1_000 * U);
    // 1.0000001 per share; three fills each lose a fraction.
    let price = U + 1;
    let units = 3 * (U + 5_000_000);
    let offer = w.post(&lender, price, units);
    let pulled = w.desk_cash();
    for _ in 0..3 {
        w.client().sell(&seller, &offer, &(U + 5_000_000), &seller);
    }
    let o = w.client().offer(&offer);
    assert_eq!((o.cash_left, o.bond_left), (0, 0));
    let bonds: i128 = w.client().repos(&1, &50).iter().map(|r| r.bond).sum();
    let dust = w.client().credit(&lender);
    assert!(dust > 0);
    assert_eq!(w.desk_cash(), bonds + dust);
    assert_eq!(pulled, bonds + dust + w.cash_token().balance(&seller));
}

/// For the 7 day term of these tests: at least one day of interest.
fn expected_owed(cash: i128, rate: i128, elapsed: i128) -> i128 {
    let num = cash * rate * elapsed.max(86_400);
    let q = num / YEAR;
    cash + if num % YEAR == 0 { q } else { q + 1 }
}

#[test]
fn interest_is_actual_360_and_rounds_up() {
    let w = World::new();
    let (_, _, id) = w.repo();
    // One day is charged from the first second: 1000 USDC at 5% is
    // 1,388,888.9 units a day, rounded up.
    for t in [START, START + 1, START + 86_400] {
        w.set_time(t);
        assert_eq!(w.client().owed(&id), CASH + 1_388_889);
    }
    // Then by the second, at 16.07... units each.
    w.set_time(START + 86_401);
    assert_eq!(w.client().owed(&id), CASH + 1_388_905);
    // A full 360 day year would be exactly 5%: no rounding when it divides.
    assert_eq!(expected_owed(CASH, 500, 360 * 86_400), CASH + 50 * U);
}

#[test]
fn repurchase_is_open_through_both_boundary_seconds() {
    let grace_end = START + WEEK + 86_400;
    for t in [START, START + WEEK - 1, START + WEEK, START + WEEK + 1, grace_end - 1, grace_end] {
        let w = World::new();
        let (lender, seller, id) = w.repo();
        w.set_time(t);
        let owed = w.client().owed(&id);
        assert_eq!(owed, expected_owed(CASH, 500, (t - START) as i128));
        assert_eq!(w.client().repurchase(&id, &owed), RepoStatus::Repurchased);
        assert_eq!(w.share_token().balance(&seller), 1_000 * U);
        assert_eq!(w.share_token().balance(&lender), 0);
        assert_eq!(w.client().credit(&lender), owed + BOND);
        assert_eq!(w.cash_token().balance(&seller), 1_100 * U - owed);
        assert_eq!(w.desk_cash(), owed + BOND);
        w.assert_no_shares_in_desk();
    }
    let w = World::new();
    let (_, _, id) = w.repo();
    w.set_time(grace_end + 1);
    assert_eq!(code(w.client().try_repurchase(&id, &(2 * CASH))), Error::GraceExpired);
}

#[test]
fn close_default_only_after_grace() {
    let w = World::new();
    let (lender, _, id) = w.repo();
    let grace_end = START + WEEK + 86_400;
    for t in [START, START + WEEK, grace_end] {
        w.set_time(t);
        assert_eq!(code(w.client().try_close_default(&id)), Error::GraceNotOver);
    }
    w.set_time(grace_end + 1);
    let cash = StellarAssetClient::new(&w.env, &w.cash);
    cash.set_authorized(&w.desk, &false);
    assert_eq!(code(w.client().try_close_default(&id)), Error::CashBlocked);
    cash.set_authorized(&w.desk, &true);
    w.client().close_default(&id);
    assert_eq!(w.client().repo(&id).status, RepoStatus::Defaulted);
    assert_eq!(w.client().credit(&lender), BOND);
    assert_eq!(w.share_token().balance(&lender), 1_000 * U);
    assert_eq!(code(w.client().try_close_default(&id)), Error::RepoNotOpen);
    assert_eq!(code(w.client().try_repurchase(&id, &CASH)), Error::RepoNotOpen);
    assert_eq!(code(w.client().try_owed(&id)), Error::RepoNotOpen);
    assert_eq!(code(w.client().try_close_default(&99)), Error::RepoNotFound);
    assert_eq!(w.client().withdraw(&lender), BOND);
    assert_eq!(code(w.client().try_withdraw(&lender)), Error::NothingToWithdraw);
    assert_eq!(w.desk_cash(), 0);
}

#[test]
fn repurchase_pulls_max_pay_and_returns_the_rest() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    w.set_time(START + 3_600);
    let owed = w.client().owed(&id);
    assert_eq!(code(w.client().try_repurchase(&id, &(owed - 1))), Error::MaxPayExceeded);
    w.client().repurchase(&id, &(owed + 7 * U));
    assert_eq!(w.cash_token().balance(&seller), 1_100 * U - owed);
    assert_eq!(w.client().credit(&lender), owed + BOND);
    assert_eq!(code(w.client().try_repurchase(&id, &owed)), Error::RepoNotOpen);
}

/// A term shorter than a day is charged in full from the start.
#[test]
fn short_terms_are_charged_for_the_whole_term() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let seller = w.holder(100 * U, 1_000 * U);
    let offer = w.client().post_offer(
        &lender, &w.share, &U, &500, &3_600, &3_600, &200, &U, &(1_000 * U), &(START + 100),
    );
    let id = w.client().sell(&seller, &offer, &(1_000 * U), &seller);
    let hour = CASH + 57_871;
    assert_eq!(w.client().owed(&id), hour);
    w.set_time(START + 3_600);
    assert_eq!(w.client().owed(&id), hour);
    w.set_time(START + 3_601);
    assert_eq!(w.client().owed(&id), hour + 16);
}

/// A lender that can no longer deliver must not take new sales: the seller could
/// claim the bond in the same ledger.
#[test]
fn sell_and_roll_reject_a_lender_who_cannot_deliver() {
    let w = World::new();
    let (_, seller, id) = w.repo();
    let second = w.holder(10_000 * U, 0);
    let offer = w.post(&second, U, 1_000 * U);
    w.share_token().approve(&second, &w.desk, &0, &0);
    assert_eq!(code(w.client().try_roll(&id, &offer, &(100 * U))), Error::LenderFault);
    let holder = w.holder(0, 1_000 * U);
    assert_eq!(code(w.client().try_sell(&holder, &offer, &U, &holder)), Error::LenderFault);
    assert_eq!(w.client().offer(&offer).units_left, 1_000 * U);
    assert_eq!(w.client().repo(&id).status, RepoStatus::Open);
    assert_eq!(w.share_token().balance(&seller), 0);
}

/// A lender whose shares are gone is at fault even while the seller is frozen:
/// otherwise the lender would get the bond back after grace with nothing to give.
#[test]
fn lender_without_the_shares_pays_even_a_frozen_seller() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    let sink = w.holder(0, 0);
    w.share_admin().set_authorized(&seller, &false);
    w.share_token().transfer(&lender, &sink, &(1_000 * U));
    assert_eq!(w.client().repurchase(&id, &0), RepoStatus::FailedDelivery);
    assert_eq!(w.cash_token().balance(&seller), 1_100 * U + BOND);
    assert_eq!(w.client().credit(&lender), 0);
}

/// Allowance offers take Stellar Asset Contract shares only.
#[test]
fn allowance_offers_reject_other_contracts() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    for asset in [w.desk.clone(), w.account()] {
        assert_eq!(
            code(w.client().try_post_offer(
                &lender, &asset, &U, &500, &WEEK, &3600, &200, &U, &U, &(START + 100),
            )),
            Error::BadAsset
        );
    }
}

/// Seller keeps the cash, pays nothing and gets the bond.
fn assert_failed_delivery(w: &World, seller: &Address, id: u64) {
    let cash_before = w.cash_token().balance(seller);
    let shares_before = w.share_token().balance(seller);
    assert_eq!(w.client().repurchase(&id, &(2 * CASH)), RepoStatus::FailedDelivery);
    assert_eq!(w.cash_token().balance(seller), cash_before + BOND);
    assert_eq!(w.share_token().balance(seller), shares_before);
    assert_eq!(w.client().repo(&id).status, RepoStatus::FailedDelivery);
    assert_eq!(w.desk_cash(), 0);
    assert_eq!(code(w.client().try_repurchase(&id, &(2 * CASH))), Error::RepoNotOpen);
    w.assert_no_shares_in_desk();
}

#[test]
fn lender_frozen_pays_the_bond() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    w.share_admin().set_authorized(&lender, &false);
    assert!(w.client().delivery_status(&id).lender_fault);
    assert_failed_delivery(&w, &seller, id);
}

#[test]
fn lender_clawed_back_pays_the_bond() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    w.share_admin().clawback(&lender, &1);
    assert_failed_delivery(&w, &seller, id);
}

#[test]
fn lender_who_sold_the_shares_pays_the_bond() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    let other = w.holder(0, 0);
    w.share_token().transfer(&lender, &other, &U);
    assert_failed_delivery(&w, &seller, id);
}

#[test]
fn lender_revoking_the_allowance_pays_the_bond() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    w.share_token().approve(&lender, &w.desk, &(1_000 * U - 1), &10_000);
    assert_failed_delivery(&w, &seller, id);
}

#[test]
fn lender_without_a_share_trustline_pays_the_bond() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    let key = w.trustline_key(&lender, &w.share_asset);
    let (w, p) = w.without(key, &[&seller, &lender]);
    let s = w.client().delivery_status(&id);
    assert!(s.lender_fault && !s.lender_authorized && s.lender_balance == 0);
    assert_eq!(w.client().repurchase(&id, &(2 * CASH)), RepoStatus::FailedDelivery);
    assert_eq!(w.cash_token().balance(&p[0]), 1_100 * U + BOND);
}

/// A classic sell offer locks the shares: `balance` still shows them, so only
/// trying the transfer reveals it. Without the probe the call would revert and
/// the lender would collect the bond after grace.
#[test]
fn lender_locking_shares_in_a_dex_offer_pays_the_bond() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    w.set_liabilities(&lender, &w.share_asset, 0, 1);
    let s = w.client().delivery_status(&id);
    assert!(!s.lender_fault && s.lender_balance == 1_000 * U);
    assert_failed_delivery(&w, &seller, id);
}

#[test]
fn lender_with_spare_shares_behind_a_dex_offer_still_delivers() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    w.share_admin().mint(&lender, &(5 * U));
    w.set_liabilities(&lender, &w.share_asset, 0, (5 * U) as i64);
    assert_eq!(w.client().repurchase(&id, &w.client().owed(&id)), RepoStatus::Repurchased);
    assert_eq!(w.share_token().balance(&seller), 1_000 * U);
}

/// Nothing about the repo may change.
fn assert_untouched(w: &World, lender: &Address, seller: &Address, id: u64) {
    assert_eq!(w.client().repo(&id).status, RepoStatus::Open);
    assert_eq!(w.client().credit(lender), 0);
    assert_eq!(w.cash_token().balance(seller), 1_100 * U);
    assert_eq!(w.share_token().balance(lender), 1_000 * U);
    assert_eq!(w.share_token().allowance(lender, &w.desk), 1_000 * U);
    assert_eq!(w.desk_cash(), BOND);
}

#[test]
fn seller_frozen_reverts_and_never_counts_against_the_lender() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    w.share_admin().set_authorized(&seller, &false);
    assert_eq!(code(w.client().try_repurchase(&id, &CASH)), Error::SellerCannotReceive);
    assert_untouched(&w, &lender, &seller, id);
    // Even when the lender is frozen too, the seller's own block comes first.
    w.share_admin().set_authorized(&lender, &false);
    assert_eq!(code(w.client().try_repurchase(&id, &CASH)), Error::SellerCannotReceive);
    assert_eq!(w.client().repo(&id).status, RepoStatus::Open);
}

#[test]
fn seller_without_a_share_trustline_reverts() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    let key = w.trustline_key(&seller, &w.share_asset);
    let (w, p) = w.without(key, &[&seller, &lender]);
    assert_eq!(code(w.client().try_repurchase(&id, &CASH)), Error::SellerCannotReceive);
    assert_untouched(&w, &p[1], &p[0], id);
}

#[test]
fn seller_with_a_low_trustline_limit_reverts() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    w.set_limit(&seller, &w.share_asset, (999 * U) as i64);
    assert_eq!(code(w.client().try_repurchase(&id, &w.client().owed(&id))), Error::ShareTransferFailed);
    assert_untouched(&w, &lender, &seller, id);
    w.set_limit(&seller, &w.share_asset, BIG);
    // Same through buying liabilities from a classic offer.
    w.set_liabilities(&seller, &w.share_asset, BIG, 0);
    assert_eq!(code(w.client().try_repurchase(&id, &w.client().owed(&id))), Error::ShareTransferFailed);
    assert_untouched(&w, &lender, &seller, id);
    w.set_liabilities(&seller, &w.share_asset, 0, 0);
    assert_eq!(w.client().repurchase(&id, &w.client().owed(&id)), RepoStatus::Repurchased);
}

#[test]
fn seller_short_of_cash_reverts() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    token_code(w.client().try_repurchase(&id, &(1_100 * U + 1)), 10);
    assert_untouched(&w, &lender, &seller, id);
}

#[test]
fn lender_without_a_cash_trustline_cannot_block_repurchase() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    let key = w.trustline_key(&lender, &w.cash_asset);
    let (w, p) = w.without(key, &[&seller, &lender]);
    let (seller, lender) = (p[0].clone(), p[1].clone());
    let owed = w.client().owed(&id);
    assert_eq!(w.client().repurchase(&id, &owed), RepoStatus::Repurchased);
    assert_eq!(w.share_token().balance(&seller), 1_000 * U);
    token_code(w.client().try_withdraw(&lender), 13);
    assert_eq!(w.client().credit(&lender), owed + BOND);
    w.open_trustline(&lender, &w.cash_asset, AUTHORIZED);
    assert_eq!(w.client().withdraw(&lender), owed + BOND);
    assert_eq!(w.cash_token().balance(&lender), owed + BOND);
}

#[test]
fn bond_is_credited_when_the_seller_has_no_cash_trustline() {
    let w = World::new();
    let lender = w.holder(10_000 * U, 0);
    let seller = w.holder(0, 1_000 * U);
    let supplier = w.holder(0, 0);
    let offer = w.post(&lender, U, 1_000 * U);
    let id = w.client().sell(&seller, &offer, &(1_000 * U), &supplier);
    w.share_admin().set_authorized(&lender, &false);
    let key = w.trustline_key(&seller, &w.cash_asset);
    let (w, p) = w.without(key, &[&seller]);
    assert_eq!(w.client().repurchase(&id, &0), RepoStatus::FailedDelivery);
    assert_eq!(w.client().credit(&p[0]), BOND);
    assert_eq!(w.desk_cash(), BOND);
}

/// An open repo and a second lender's offer at `price`.
fn roll_setup(price: i128) -> (World, Address, Address, Address, u64, u64) {
    let w = World::new();
    let (old, seller, id) = w.repo();
    let new = w.holder(10_000 * U, 0);
    w.set_time(START + 86_400);
    let offer = w.post(&new, price, 1_000 * U);
    (w, old, new, seller, id, offer)
}

#[test]
fn roll_to_a_cheaper_bid_charges_the_shortfall() {
    let (w, old, new, seller, id, offer) = roll_setup(U - U / 100);
    let owed = w.client().owed(&id);
    let new_cash = 990 * U;
    let short = owed - new_cash;
    assert_eq!(code(w.client().try_roll(&id, &offer, &(short - 1))), Error::MaxPayExceeded);
    assert_eq!(code(w.client().try_roll(&id, &offer, &-1)), Error::MaxPayExceeded);
    assert_eq!(w.share_token().balance(&old), 1_000 * U);
    let next = w.client().roll(&id, &offer, &(short + 3 * U));
    assert_eq!(w.cash_token().balance(&seller), 1_100 * U - short);
    assert_eq!(w.client().credit(&old), owed + BOND);
    assert_eq!(w.share_token().balance(&old), 0);
    assert_eq!(w.share_token().balance(&new), 1_000 * U);
    assert_eq!(w.client().repo(&id).status, RepoStatus::Rolled);
    let r = w.client().repo(&next);
    assert_eq!((r.lender.clone(), r.cash, r.status), (new, new_cash, RepoStatus::Open));
    assert_eq!(r.opened_at, START + 86_400);
    assert_eq!(w.desk_cash(), owed + BOND + r.bond);
    assert_eq!(code(w.client().try_roll(&id, &offer, &short)), Error::RepoNotOpen);
    w.assert_no_shares_in_desk();
    // The rolled repo ends like any other.
    let due = w.client().owed(&next);
    w.client().repurchase(&next, &due);
    assert_eq!(w.share_token().balance(&seller), 1_000 * U);
}

#[test]
fn roll_to_a_higher_bid_pays_the_surplus_without_pulling() {
    let (w, old, _, seller, id, offer) = roll_setup(U + U / 100);
    let owed = w.client().owed(&id);
    w.client().roll(&id, &offer, &0);
    assert_eq!(w.cash_token().balance(&seller), 1_100 * U + 1_010 * U - owed);
    assert_eq!(w.client().credit(&old), owed + BOND);
}

#[test]
fn roll_guards() {
    let (w, old, new, seller, id, offer) = roll_setup(U + U / 100);
    let c = w.client();
    let fail = |o: u64| code(c.try_roll(&id, &o, &(100 * U)));
    assert_eq!(fail(99), Error::OfferNotFound);
    let same_lender = w.post(&old, U, 1_000 * U);
    assert_eq!(fail(same_lender), Error::BadParty);
    w.open_trustline(&seller, &w.cash_asset, AUTHORIZED);
    StellarAssetClient::new(&w.env, &w.cash).mint(&seller, &(5_000 * U));
    let own = w.post(&seller, U, 1_000 * U);
    assert_eq!(fail(own), Error::BadParty);
    let small = w.post(&new, U, 999 * U);
    assert_eq!(fail(small), Error::InsufficientUnits);
    let picky = c.post_offer(
        &new, &w.share, &U, &500, &WEEK, &3600, &200, &(1_001 * U), &(1_500 * U), &(w.now() + 100),
    );
    assert_eq!(fail(picky), Error::BelowMinUnits);

    let other = w.env.register_stellar_asset_contract_v2(Address::generate(&w.env));
    let other_asset = other.asset();
    w.open_trustline(&new, &other_asset, AUTHORIZED);
    let wrong = c.post_offer(
        &new, &other.address(), &U, &500, &WEEK, &3600, &200, &U, &(1_000 * U), &(w.now() + 100),
    );
    assert_eq!(fail(wrong), Error::AssetMismatch);

    w.share_admin().set_authorized(&seller, &false);
    assert_eq!(fail(offer), Error::SellerCannotReceive);
    w.share_admin().set_authorized(&seller, &true);

    w.share_admin().set_authorized(&old, &false);
    assert_eq!(fail(offer), Error::LenderFault);
    w.share_admin().set_authorized(&old, &true);

    w.set_liabilities(&old, &w.share_asset, 0, 1);
    assert_eq!(fail(offer), Error::ShareTransferFailed);
    w.set_liabilities(&old, &w.share_asset, 0, 0);

    w.share_admin().set_authorized(&new, &false);
    assert_eq!(fail(offer), Error::ShareTransferFailed);
    w.share_admin().set_authorized(&new, &true);

    w.share_token().approve(&old, &w.desk, &0, &10_000);
    assert_eq!(fail(offer), Error::LenderFault);

    let expiry = c.offer(&offer).expires_at;
    w.set_time(expiry);
    w.share_token().approve(&old, &w.desk, &(1_000 * U), &10_000);
    assert_eq!(fail(offer), Error::OfferExpired);
    assert_eq!(c.offer(&offer).units_left, 1_000 * U);
    assert_eq!(c.repo(&id).status, RepoStatus::Open);
}

#[test]
fn roll_is_open_through_the_last_grace_second_only() {
    let grace_end = START + WEEK + 86_400;
    for (t, ok) in [(grace_end, true), (grace_end + 1, false)] {
        let w = World::new();
        let (_, _, id) = w.repo();
        let new = w.holder(10_000 * U, 0);
        w.set_time(t);
        let offer = w.post(&new, U, 1_000 * U);
        let r = w.client().try_roll(&id, &offer, &(100 * U));
        if ok {
            assert!(r.is_ok());
        } else {
            assert_eq!(code(r), Error::GraceExpired);
        }
    }
}

#[test]
fn every_party_signs_its_own_action() {
    let w = World::new();
    let (lender, seller, id) = w.repo();
    let offer = w.post(&lender, U, 10 * U);
    w.env.set_auths(&[]);
    let c = w.client();
    assert!(c.try_cancel_offer(&offer).is_err());
    assert!(c.try_sell(&seller, &offer, &U, &seller).is_err());
    assert!(c.try_repurchase(&id, &CASH).is_err());
    assert!(c.try_roll(&id, &offer, &CASH).is_err());
    assert!(c.try_withdraw(&lender).is_err());
    assert!(c
        .try_post_offer(&lender, &w.share, &U, &500, &WEEK, &3600, &200, &U, &U, &(START + 100))
        .is_err());
    // Anyone may close a default.
    w.set_time(START + WEEK + 86_401);
    c.close_default(&id);
}

#[test]
fn the_desk_cannot_hold_the_shares() {
    let w = World::new();
    let (_, _, _) = w.repo();
    let holder = w.holder(0, U);
    match w.share_token().try_transfer(&holder, &w.desk, &U) {
        Err(Ok(e)) => assert_eq!(e, soroban_sdk::Error::from_contract_error(11)),
        other => panic!("{:?}", other),
    }
    w.assert_no_shares_in_desk();
}

#[test]
fn views_page_through_offers_and_repos() {
    let w = World::new();
    let (lender, _, _) = w.repo();
    for _ in 0..55 {
        w.post(&lender, U, U);
    }
    let c = w.client();
    assert_eq!(c.cash(), w.cash);
    assert_eq!(c.offers(&0, &100).len(), PAGE);
    assert_eq!(c.offers(&1, &3).len(), 3);
    assert_eq!(c.offers(&56, &50).len(), 1);
    assert_eq!(c.offers(&57, &50).len(), 0);
    assert_eq!(c.offers(&u64::MAX, &50).len(), 0);
    assert_eq!(c.repos(&1, &50).len(), 1);
    assert_eq!(code(c.try_offer(&1000)), Error::OfferNotFound);
    assert_eq!(code(c.try_repo(&1000)), Error::RepoNotFound);
}

#[cfg(feature = "part")]
mod part;
mod property;
mod signed;
mod v2;
