//! The real `sealed_cash` token and Spiko's own share token. Amounts have zero
//! blinding here, so a commitment is `amount * G` and every balance can be checked.
//! `Books` stands in for the proof: it accepts a payment only if the sender's old
//! balance is the new balance plus the amount, which is what the circuit proves.
extern crate std;
use super::*;
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, EnvTestConfig, Ledger, MockAuth, MockAuthInvoke},
    token::StellarAssetClient,
    vec,
    xdr::ToXdr,
    IntoVal, Val, Vec,
};
use std::{panic::AssertUnwindSafe, string::String as StdString, vec::Vec as StdVec};
use stellar_confidential::{verifier::CircuitType, RegisterData, RegisterPayload, WithdrawData, WithdrawPayload};
use stellar_contract_utils::crypto::grumpkin::{Grumpkin, Point};

mod property;

#[allow(dead_code, unused_attributes)]
#[path = "../../sealed_cash/src/lib.rs"]
mod sealed_cash;
#[allow(dead_code, unused_attributes)]
#[path = "../../auditor_keys/src/lib.rs"]
mod auditor_keys;

pub const START: u64 = 1_800_000_000;
pub const HOUR: u64 = 3_600;
pub const LOT: i128 = 1_000_000;
pub const PURSE: u128 = 10_000;
pub const LENT: u128 = 980;
pub const BUY_BACK: u128 = 981;
pub const STAKE: u128 = 50;

mod books {
    use super::*;

    #[contract]
    pub struct Books;

    #[contractimpl]
    impl Books {
        pub fn verify_proof(env: Env, circuit_type: CircuitType, public_inputs: Bytes, _proof: Bytes) -> bool {
            let point = |at: u32| -> Point { public_inputs.slice(at..at + 64).try_into().unwrap() };
            match circuit_type {
                CircuitType::Register => true,
                // C_spend at limb 0, C_spend' at 11, C_transfer at 13.
                CircuitType::Transfer => point(0) == Grumpkin::add(&env, &point(11 * 32), &point(13 * 32)),
                _ => false,
            }
        }
    }
}

pub struct World {
    pub env: Env,
    pub usdc: Address,
    pub cash: Address,
    pub shares: Address,
    manager: Address,
    admin: Address,
    pub seller: Address,
    pub lender: Address,
}

fn wasm(name: &str) -> StdVec<u8> {
    let path = std::format!("{}/../../target/spiko/{}.wasm", env!("CARGO_MANIFEST_DIR"), name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}. Run bench/build-spiko.sh first"))
}

impl World {
    pub fn new() -> World {
        let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
        env.cost_estimate().budget().reset_unlimited();
        env.ledger().with_mut(|l| l.timestamp = START);
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let manager = env.register(wasm("permission_manager").as_slice(), (admin.clone(),));
        let text = |s: &str| soroban_sdk::String::from_str(&env, s);
        let shares = env.register(wasm("token").as_slice(), (admin.clone(), text("Spiko US T-Bills"), text("USTBL"), 5u32));
        let usdc = env.register_stellar_asset_contract_v2(admin.clone()).address();
        let auditors = env.register(auditor_keys::AuditorKeys, ());
        auditor_keys::AuditorKeysClient::new(&env, &auditors).add_key(&Grumpkin::generator(&env));
        let cash = env.register(sealed_cash::SealedCash, (usdc.clone(), env.register(books::Books, ()), auditors));
        let [seller, lender] = [0; 2].map(|_| Address::generate(&env));
        let w = World { env, usdc, cash, shares, manager, admin, seller, lender };
        w.call(&w.shares, "set_permission_manager", vec![&w.env, w.manager.to_val()]);
        for role in ["WLISTER", "MINTER"] {
            w.role("grant_role", &w.admin, role);
        }
        for who in [&w.seller, &w.lender] {
            w.allow(who, true);
            w.call(&w.shares, "mint", vec![&w.env, who.to_val(), (10 * LOT).into_val(&w.env), w.admin.to_val()]);
            StellarAssetClient::new(&w.env, &w.usdc).mint(who, &(PURSE as i128));
            w.token().register(who, &0, &w.registration());
            w.token().deposit(who, who, &(PURSE as i128));
            w.token().merge(who);
        }
        w
    }

    fn call(&self, id: &Address, f: &str, args: Vec<Val>) {
        self.env.invoke_contract::<Val>(id, &Symbol::new(&self.env, f), args);
    }
    fn role(&self, f: &str, who: &Address, role: &str) {
        let role = Symbol::new(&self.env, role).to_val();
        self.call(&self.manager, f, vec![&self.env, self.admin.to_val(), who.to_val(), role]);
    }
    /// The issuer adds a holder to its allowlist, or removes it.
    pub fn allow(&self, who: &Address, on: bool) {
        self.role(if on { "grant_role" } else { "revoke_role" }, who, "WLISTED");
    }

    pub fn token(&self) -> ConfidentialTokenClient<'_> {
        ConfidentialTokenClient::new(&self.env, &self.cash)
    }
    pub fn share(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.shares)
    }
    pub fn now(&self) -> u64 {
        self.env.ledger().timestamp()
    }
    pub fn set_time(&self, t: u64) {
        self.env.ledger().with_mut(|l| l.timestamp = t);
    }

    pub fn point(&self, amount: u128) -> Point {
        match amount {
            0 => Grumpkin::identity(&self.env),
            _ => Grumpkin::mul(&self.env, &Grumpkin::generator(&self.env), amount),
        }
    }
    fn field(&self, last: u8) -> BytesN<32> {
        let mut b = [0; 32];
        b[31] = last;
        BytesN::from_array(&self.env, &b)
    }
    pub fn registration(&self) -> Bytes {
        let g = Grumpkin::generator(&self.env);
        RegisterData { payload: RegisterPayload { y: g.clone(), pvk: g }, proof: Bytes::new(&self.env) }.to_xdr(&self.env)
    }
    /// A payment out of what `from` can spend now.
    pub fn pay(&self, from: &Address, amount: u128) -> Bytes {
        let old = self.token().confidential_balance(from).spendable_commitment;
        let c_transfer = self.point(amount);
        TransferData {
            payload: TransferPayload {
                c_spend_new: Grumpkin::sub(&self.env, &old, &c_transfer),
                c_transfer,
                r_e_point: Grumpkin::generator(&self.env),
                v_tilde: self.field(1),
                b_tilde: self.field(2),
                sigma: self.field(3),
                v_tilde_aud_r: self.field(4),
                r_tilde_aud_r: self.field(5),
                v_tilde_aud_s: self.field(6),
                b_tilde_aud_s: self.field(7),
                r_tilde_aud_s: self.field(8),
            },
            proof: Bytes::new(&self.env),
        }
        .to_xdr(&self.env)
    }
    pub fn note(&self, amount: u128) -> Note {
        Note {
            commitment: self.point(amount),
            r_e_point: Grumpkin::generator(&self.env),
            sigma: self.field(3),
            v_tilde: self.field(1),
        }
    }
    /// What an account can spend and what waits for a merge.
    pub fn holds(&self, who: &Address, spendable: u128, receiving: u128) {
        let b = self.token().confidential_balance(who);
        assert_eq!(b.spendable_commitment, self.point(spendable), "spendable is not {spendable}");
        assert_eq!(b.receiving_commitment, self.point(receiving), "receiving is not {receiving}");
    }

    pub fn terms(&self) -> Terms {
        Terms {
            lender: self.lender.clone(),
            seller: self.seller.clone(),
            shares: self.shares.clone(),
            units: LOT,
            cash: self.cash.clone(),
            open_by: self.now() + HOUR,
            term_secs: 24 * HOUR,
            grace_secs: 2 * HOUR,
            delivery_secs: 3 * HOUR,
        }
    }
    pub fn repo(&self, id: &Address) -> SealedRepoClient<'_> {
        SealedRepoClient::new(&self.env, id)
    }
    pub fn created(&self) -> Address {
        let id = self.env.register(SealedRepo, (self.terms(),));
        self.repo(&id).register(&0, &self.registration());
        id
    }
    pub fn funded(&self) -> Address {
        let id = self.created();
        self.repo(&id).fund(&self.pay(&self.lender, STAKE));
        id
    }
    pub fn opened(&self) -> Address {
        let id = self.funded();
        self.repo(&id).open(&self.pay(&self.lender, LENT), &self.note(BUY_BACK), &self.note(BUY_BACK));
        self.token().merge(&self.seller);
        id
    }
    /// Asked for one hour in, so `deliver_by` is counted from maturity.
    pub fn returning(&self) -> Address {
        let id = self.opened();
        self.set_time(START + HOUR);
        self.repo(&id).request_return(&self.pay(&self.seller, BUY_BACK));
        id
    }
    /// `who` signed `id.f` itself in the last call, not only something under it.
    fn signed(&self, who: &Address, id: &Address, f: &str) -> bool {
        self.env.auths().iter().any(|(a, call)| {
            a == who
                && matches!(&call.function, AuthorizedFunction::Contract((c, name, _)) if c == id && *name == Symbol::new(&self.env, f))
        })
    }
}

fn is<T: std::fmt::Debug, C: std::fmt::Debug>(got: Result<Result<T, C>, Result<Error, soroban_sdk::InvokeError>>, want: Error) {
    assert!(matches!(got, Err(Ok(e)) if e == want), "expected {want:?}, got {got:?}");
}
/// Fails inside the share or cash token, or for a missing signature.
fn fails<T: std::fmt::Debug, C: std::fmt::Debug>(got: Result<Result<T, C>, Result<Error, soroban_sdk::InvokeError>>) {
    assert!(matches!(got, Err(Err(_))), "expected a failure in a token, got {got:?}");
}

#[test]
fn a_repo_returns_the_shares_and_pays_the_lender() {
    let w = World::new();
    let id = w.opened();
    assert_eq!(w.share().balance(&w.lender), 11 * LOT);
    w.holds(&w.seller, PURSE + LENT, 0);
    w.holds(&w.lender, PURSE - STAKE - LENT, 0);
    w.holds(&id, 0, STAKE);

    w.set_time(START + 20 * HOUR);
    w.repo(&id).request_return(&w.pay(&w.seller, BUY_BACK));
    assert!(w.signed(&w.seller, &id, "request_return"));
    w.holds(&id, BUY_BACK + STAKE, 0);

    w.repo(&id).deliver();
    assert!(w.signed(&w.lender, &id, "deliver"));
    assert_eq!(w.share().balance(&w.seller), 10 * LOT);
    assert_eq!(w.share().balance(&w.lender), 10 * LOT);

    w.repo(&id).collect(&w.pay(&id, BUY_BACK + STAKE));
    assert!(w.signed(&w.lender, &id, "collect"));
    w.token().merge(&w.lender);
    w.holds(&w.lender, PURSE + BUY_BACK - LENT, 0);
    w.holds(&w.seller, PURSE + LENT - BUY_BACK, 0);
    w.holds(&id, 0, 0);
    assert_eq!(w.share().balance(&id), 0);
}

#[test]
fn opening_takes_both_signatures() {
    let w = World::new();
    let id = w.funded();
    assert!(w.signed(&w.lender, &id, "fund"));
    w.repo(&id).open(&w.pay(&w.lender, LENT), &w.note(BUY_BACK), &w.note(BUY_BACK));
    assert!(w.signed(&w.seller, &id, "open"));
    assert!(w.signed(&w.lender, &id, "open"));
    is(w.repo(&id).try_open(&w.pay(&w.lender, LENT), &w.note(1), &w.note(1)), Error::WrongStatus);
}

#[contract]
struct Wallet;

/// Such a seller could refuse the refund in `unwind` and lock the lender's bond.
#[test]
fn a_seller_with_code_cannot_open() {
    let w = World::new();
    let id = w.funded();
    w.env.register_at(&w.seller, Wallet, ());
    is(w.repo(&id).try_open(&w.pay(&w.lender, LENT), &w.note(BUY_BACK), &w.note(BUY_BACK)), Error::BadParty);
}

/// The parties agreed the right amount with a wrong salt. The repo keeps the one
/// that was proved, which is the one that opens its balance.
#[test]
fn a_repo_stores_the_note_that_was_proved() {
    let w = World::new();
    let id = w.funded();
    let wrong = Note { sigma: w.field(9), ..w.note(BUY_BACK) };
    w.repo(&id).open(&w.pay(&w.lender, LENT), &wrong, &wrong);
    w.repo(&id).request_return(&w.pay(&w.seller, BUY_BACK));
    assert_eq!(w.repo(&id).repo().notes.get(REPAY), Some(w.note(BUY_BACK)));
    w.set_time(START + 30 * 24 * HOUR);
    w.repo(&id).unwind(&w.pay(&id, BUY_BACK));
    assert_eq!(w.repo(&id).repo().notes.get(REFUND), Some(w.note(BUY_BACK)));
}

#[test]
fn a_buy_back_must_be_the_agreed_amount() {
    let w = World::new();
    let id = w.opened();
    for amount in [0, 1, BUY_BACK - 1, BUY_BACK + 1] {
        is(w.repo(&id).try_request_return(&w.pay(&w.seller, amount)), Error::WrongAmount);
    }
    is(w.repo(&id).try_request_return(&42u32.to_xdr(&w.env)), Error::BadPayment);
    w.holds(&w.seller, PURSE + LENT, 0);
    w.repo(&id).request_return(&w.pay(&w.seller, BUY_BACK));
}

#[test]
fn a_payment_that_does_not_balance_moves_nothing() {
    let w = World::new();
    let id = w.opened();
    let stale = w.pay(&w.lender, BUY_BACK);
    fails(w.repo(&id).try_request_return(&stale));
    assert_eq!(w.repo(&id).repo().status, Status::Open);
    w.holds(&id, 0, STAKE);
}

#[test]
fn an_offer_ends() {
    let w = World::new();
    let id = w.funded();
    w.set_time(START + HOUR + 1);
    is(w.repo(&id).try_open(&w.pay(&w.lender, LENT), &w.note(BUY_BACK), &w.note(BUY_BACK)), Error::OfferExpired);
    w.set_time(START + HOUR);
    w.repo(&id).open(&w.pay(&w.lender, LENT), &w.note(BUY_BACK), &w.note(BUY_BACK));
}

#[test]
fn the_seller_keeps_one_raw_unit() {
    let w = World::new();
    let id = w.funded();
    let elsewhere = w.lender.clone();
    w.share().transfer(&w.seller, &elsewhere, &(9 * LOT));
    is(w.repo(&id).try_open(&w.pay(&w.lender, LENT), &w.note(BUY_BACK), &w.note(BUY_BACK)), Error::KeepOneUnit);
    assert_eq!(w.share().balance(&w.seller), LOT);
    w.share().transfer(&elsewhere, &w.seller, &1);
    w.repo(&id).open(&w.pay(&w.lender, LENT), &w.note(BUY_BACK), &w.note(BUY_BACK));
}

#[test]
fn a_default_leaves_the_lender_the_shares_and_the_bond() {
    let w = World::new();
    let id = w.opened();
    w.set_time(START + 26 * HOUR);
    is(w.repo(&id).try_close_default(), Error::GraceNotOver);
    is(w.repo(&id).try_collect(&w.pay(&id, 0)), Error::WrongStatus);
    w.set_time(START + 26 * HOUR + 1);
    is(w.repo(&id).try_request_return(&w.pay(&w.seller, BUY_BACK)), Error::GraceExpired);
    w.repo(&id).close_default();
    w.repo(&id).collect(&w.pay(&id, STAKE));
    assert!(w.signed(&w.lender, &id, "collect"));
    w.holds(&w.lender, PURSE - STAKE - LENT, STAKE);
    assert_eq!(w.share().balance(&w.lender), 11 * LOT);
}

#[test]
fn a_missed_delivery_pays_the_seller_its_payment_and_the_bond() {
    let w = World::new();
    let id = w.returning();
    // Asked for on the first day, due three hours after maturity.
    assert_eq!(w.repo(&id).repo().deliver_by, START + 27 * HOUR);
    w.set_time(START + 27 * HOUR);
    is(w.repo(&id).try_claim_failed(), Error::DeliveryPending);
    w.set_time(START + 27 * HOUR + 1);
    w.repo(&id).claim_failed();
    assert!(w.signed(&w.seller, &id, "claim_failed"));
    is(w.repo(&id).try_deliver(), Error::WrongStatus);
    w.repo(&id).collect(&w.pay(&id, BUY_BACK + STAKE));
    assert!(w.signed(&w.seller, &id, "collect"));
    w.holds(&w.seller, PURSE + LENT - BUY_BACK, BUY_BACK + STAKE);
}

#[test]
fn a_late_delivery_counts_until_the_seller_claims() {
    let w = World::new();
    let id = w.returning();
    w.set_time(START + 60 * HOUR);
    w.repo(&id).deliver();
    is(w.repo(&id).try_claim_failed(), Error::WrongStatus);
    assert_eq!(w.share().balance(&w.seller), 10 * LOT);
}

#[test]
fn a_seller_the_issuer_removed_gets_its_payment_back_and_not_the_bond() {
    let w = World::new();
    let id = w.returning();
    w.allow(&w.seller, false);
    fails(w.repo(&id).try_deliver());
    let deliver_by = w.repo(&id).repo().deliver_by;
    w.set_time(deliver_by + 1);
    fails(w.repo(&id).try_claim_failed());
    w.set_time(deliver_by + CLAIM_SECS);
    is(w.repo(&id).try_unwind(&w.pay(&id, BUY_BACK)), Error::DeliveryPending);
    w.set_time(deliver_by + CLAIM_SECS + 1);
    for amount in [0, BUY_BACK - 1, BUY_BACK + 1, BUY_BACK + STAKE] {
        is(w.repo(&id).try_unwind(&w.pay(&id, amount)), Error::WrongAmount);
    }
    w.repo(&id).unwind(&w.pay(&id, BUY_BACK));
    w.holds(&w.seller, PURSE + LENT - BUY_BACK, BUY_BACK);
    w.repo(&id).collect(&w.pay(&id, STAKE));
    assert!(w.signed(&w.lender, &id, "collect"));
    w.holds(&w.lender, PURSE - STAKE - LENT, STAKE);
}

#[test]
fn the_lender_takes_an_unused_bond_back() {
    let w = World::new();
    let id = w.funded();
    w.repo(&id).cancel();
    assert!(w.signed(&w.lender, &id, "cancel"));
    is(w.repo(&id).try_open(&w.pay(&w.lender, LENT), &w.note(BUY_BACK), &w.note(BUY_BACK)), Error::WrongStatus);
    w.repo(&id).collect(&w.pay(&id, STAKE));
    w.token().merge(&w.lender);
    w.holds(&w.lender, PURSE, 0);
    let open = w.opened();
    is(w.repo(&open).try_cancel(), Error::WrongStatus);
}

#[test]
fn a_repo_is_funded_once_by_its_lender() {
    let w = World::new();
    let id = w.created();
    is(w.repo(&id).try_open(&w.pay(&w.lender, LENT), &w.note(1), &w.note(1)), Error::WrongStatus);
    w.repo(&id).fund(&w.pay(&w.lender, STAKE));
    is(w.repo(&id).try_fund(&w.pay(&w.lender, STAKE)), Error::WrongStatus);
    is(w.repo(&id).try_register(&0, &w.registration()), Error::WrongStatus);
}

/// A stranger's own signature is enough to send to a person, never to a repo.
#[test]
fn nobody_can_send_a_repo_money_it_did_not_ask_for() {
    let w = World::new();
    let id = w.opened();
    let from = &w.lender;
    let transfer = |to: &Address| {
        let data = w.pay(from, 1);
        w.env.mock_auths(&[MockAuth {
            address: from,
            invoke: &MockAuthInvoke {
                contract: &w.cash,
                fn_name: "confidential_transfer",
                args: (from, to, data.clone()).into_val(&w.env),
                sub_invokes: &[],
            },
        }]);
        w.token().try_confidential_transfer(from, to, &data).is_ok()
    };
    assert!(transfer(&w.seller));
    assert!(!transfer(&id));

    let deposit = |to: &Address| {
        w.env.mock_auths(&[MockAuth {
            address: from,
            invoke: &MockAuthInvoke {
                contract: &w.cash,
                fn_name: "deposit",
                args: (from, to, 0i128).into_val(&w.env),
                sub_invokes: &[MockAuthInvoke {
                    contract: &w.usdc,
                    fn_name: "transfer",
                    args: (from, &w.cash, 0i128).into_val(&w.env),
                    sub_invokes: &[],
                }],
            },
        }]);
        w.token().try_deposit(from, to, &0).is_ok()
    };
    assert!(deposit(&w.seller));
    assert!(!deposit(&id));
    w.holds(&id, 0, STAKE);
}

/// With no signature at all, only the calls that anyone may make go through.
#[test]
fn the_repo_account_obeys_the_repo_only() {
    let w = World::new();
    let id = w.returning();
    w.env.set_auths(&[]);
    assert!(w.token().try_merge(&id).is_err());
    assert!(w.token().try_confidential_transfer(&id, &w.seller, &w.pay(&id, 1)).is_err());
    let g = Grumpkin::generator(&w.env);
    let withdraw = WithdrawData {
        payload: WithdrawPayload {
            c_spend_new: g.clone(),
            b_tilde: w.field(1),
            r_e_point: g,
            sigma: w.field(1),
            b_tilde_aud_s: w.field(1),
            r_tilde_aud_s: w.field(1),
        },
        proof: Bytes::new(&w.env),
    };
    assert!(w.token().try_withdraw(&id, &w.seller, &1, &withdraw.to_xdr(&w.env)).is_err());
    fails(w.repo(&id).try_deliver());
    w.holds(&id, BUY_BACK + STAKE, 0);
}

#[test]
fn terms_out_of_range_make_no_repo() {
    let w = World::new();
    let refused = |change: &dyn Fn(&mut Terms), code: Error| {
        let mut terms = w.terms();
        change(&mut terms);
        let r = std::panic::catch_unwind(AssertUnwindSafe(|| w.env.register(SealedRepo, (terms,))));
        let panic = r.expect_err("the constructor accepted it");
        let text = panic.downcast_ref::<StdString>().cloned().unwrap_or_default();
        assert!(text.contains(&std::format!("Error(Contract, #{})", code as u32)), "{code:?}: {text}");
    };
    refused(&|t| t.seller = t.lender.clone(), Error::BadParty);
    refused(&|t| t.shares = t.cash.clone(), Error::BadAsset);
    refused(&|t| t.shares = w.usdc.clone(), Error::BadAsset);
    refused(&|t| t.shares = w.seller.clone(), Error::BadAsset);
    refused(&|t| t.units = 0, Error::InvalidUnits);
    refused(&|t| t.term_secs = MIN_TERM - 1, Error::InvalidTerm);
    refused(&|t| t.term_secs = MAX_TERM + 1, Error::InvalidTerm);
    refused(&|t| t.grace_secs = MIN_GRACE - 1, Error::InvalidGrace);
    refused(&|t| t.grace_secs = MAX_GRACE + 1, Error::InvalidGrace);
    refused(&|t| t.delivery_secs = MIN_GRACE - 1, Error::InvalidDelivery);
    refused(&|t| t.delivery_secs = MAX_GRACE + 1, Error::InvalidDelivery);
    refused(&|t| t.open_by = START, Error::InvalidExpiry);
    refused(&|t| t.open_by = START + MAX_OFFER_LIFE + 1, Error::InvalidExpiry);
}
