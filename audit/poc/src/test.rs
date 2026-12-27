//! Harness copied from contracts/desk/src/test.rs (World and helpers only).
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
    pub cash_issuer: StellarAssetIssuer,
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
            cash_issuer: cash_sac.issuer(),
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

    /// Like `holder`, for a contract address. `mock_auths` can only sign for these.
    pub fn signer(&self, cash: i128, shares: i128) -> Address {
        let who = Address::generate(&self.env);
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
                cash_issuer: self.cash_issuer,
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

mod findings;
mod fund;
mod signed;
mod sound;
mod tokens;
