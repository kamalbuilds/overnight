//! The real desk and Spiko's own token. Every signature here is an auth entry with
//! delegated signers, as a wallet builds it: nothing is mocked in the calls under test.
extern crate std;
use super::*;
use desk::{Desk, DeskClient, RepoStatus};
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{
        InvokeContractArgs, ScVal, SorobanAddressCredentials, SorobanAddressCredentialsWithDelegates,
        SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
        SorobanCredentials, SorobanDelegateSignature, StringM, VecM,
    },
    IntoVal,
};
use std::{sync::atomic::{AtomicI64, Ordering}, vec::Vec as StdVec};

static NONCE: AtomicI64 = AtomicI64::new(1);

const START: u64 = 1_800_000_000;
const HOUR: u64 = 3_600;
const WEEK: u64 = 7 * 86_400;
const USD: i128 = 10_000_000;
/// 1,000 shares at 5 decimals, at 1.00 USDC a share.
const LOT: i128 = 1_000 * 100_000;
const PRICE: i128 = 100 * USD;
/// Price plus a 2% bond for one lot.
const LOCKED: i128 = 1_020 * USD;

/// A signer that says yes, or no.
mod person {
    use super::*;
    #[contract]
    pub struct Person;
    #[contractimpl]
    impl Person {
        pub fn __constructor(env: Env, signs: bool) {
            env.storage().instance().set(&0u32, &signs);
        }
    }
    #[contractimpl]
    impl CustomAccountInterface for Person {
        type Signature = ();
        type Error = Error;
        fn __check_auth(env: Env, _payload: Hash<32>, _signature: (), _contexts: Vec<Context>) -> Result<(), Error> {
            if env.storage().instance().get(&0u32).unwrap() { Ok(()) } else { Err(Error::NotAllowed) }
        }
    }
}

struct World {
    env: Env,
    owner: Address,
    key: Address,
    seller: Address,
    treasury: Address,
    desk: Address,
    usdc: Address,
    shares: Address,
}

type Call<'a> = (&'a Address, &'a str, Vec<Val>);

fn wasm(name: &str) -> StdVec<u8> {
    let path = std::format!("{}/../../target/spiko/{}.wasm", env!("CARGO_MANIFEST_DIR"), name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}. Run bench/build-spiko.sh first"))
}

impl World {
    fn new() -> World {
        let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
        env.cost_estimate().budget().reset_unlimited();
        env.ledger().with_mut(|l| l.timestamp = START);
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let [owner, key, seller] = [0; 3].map(|_| env.register(person::Person, (true,)));
        let usdc = env.register_stellar_asset_contract_v2(admin.clone()).address();
        let desk = env.register(Desk, (usdc.clone(),));
        let treasury = env.register(Treasury, (owner.clone(), desk.clone(), usdc.clone()));
        let manager = env.register(wasm("permission_manager").as_slice(), (admin.clone(),));
        let text = |s: &str| soroban_sdk::String::from_str(&env, s);
        let shares = env.register(wasm("token").as_slice(), (admin.clone(), text("Spiko US T-Bills"), text("USTBL"), 5u32));
        let call = |id: &Address, f: &str, args: Vec<Val>| env.invoke_contract::<Val>(id, &Symbol::new(&env, f), args);
        call(&shares, "set_permission_manager", vec![&env, manager.to_val()]);
        for (who, role) in [(&admin, "WLISTER"), (&admin, "MINTER"), (&treasury, "WLISTED"), (&seller, "WLISTED")] {
            call(&manager, "grant_role", vec![&env, admin.to_val(), who.to_val(), Symbol::new(&env, role).to_val()]);
        }
        for who in [&treasury, &seller] {
            call(&shares, "mint", vec![&env, who.to_val(), (5 * LOT).into_val(&env), admin.to_val()]);
            StellarAssetClient::new(&env, &usdc).mint(who, &(10_000 * USD));
        }
        let w = World { env: env.clone(), owner, key, seller, treasury, desk, usdc, shares };
        w.client().allow(&w.key, &w.limits());
        env.set_auths(&[]);
        w
    }

    fn client(&self) -> TreasuryClient<'_> {
        TreasuryClient::new(&self.env, &self.treasury)
    }
    fn desk(&self) -> DeskClient<'_> {
        DeskClient::new(&self.env, &self.desk)
    }
    fn usdc(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.usdc).balance(who)
    }
    fn held(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.shares).balance(who)
    }
    fn at(&self, t: u64) {
        self.env.ledger().with_mut(|l| l.timestamp = t);
    }

    fn limits(&self) -> Limits {
        Limits {
            asset: self.shares.clone(),
            cash: 2 * LOCKED,
            max_price: PRICE,
            min_rate_bps: 400,
            max_bond_bps: 200,
            max_term_secs: WEEK + HOUR,
            min_delivery_secs: HOUR,
            until: START + WEEK,
        }
    }
    fn terms(&self) -> desk::Terms {
        desk::Terms {
            price: PRICE,
            rate_bps: 500,
            term_secs: WEEK,
            grace_secs: HOUR,
            bond_bps: 200,
            min_units: LOT,
            units: LOT,
            expires_at: self.env.ledger().timestamp() + HOUR,
        }
    }

    fn invocation(&self, (id, f, args): &Call, under: StdVec<SorobanAuthorizedInvocation>) -> SorobanAuthorizedInvocation {
        SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: (*id).try_into().unwrap(),
                function_name: StringM::try_from(*f).unwrap().into(),
                args: args.iter().map(|v| ScVal::try_from_val(&self.env, &v).unwrap()).collect::<StdVec<_>>().try_into().unwrap(),
            }),
            sub_invocations: under.try_into().unwrap(),
        }
    }
    /// The next call carries one auth entry of `who`, signed by `signers`.
    fn sign(&self, who: &Address, signers: &[&Address], root: Call, under: &[Call]) {
        let mut delegates: StdVec<_> = signers
            .iter()
            .map(|s| SorobanDelegateSignature {
                address: (*s).try_into().unwrap(),
                signature: ScVal::Void,
                nested_delegates: VecM::default(),
            })
            .collect();
        delegates.sort_by(|a, b| a.address.cmp(&b.address));
        let under = under.iter().map(|c| self.invocation(c, StdVec::new())).collect();
        let nonce = NONCE.fetch_add(1, Ordering::Relaxed);
        self.env.set_auths(&[SorobanAuthorizationEntry {
            credentials: SorobanCredentials::AddressWithDelegates(SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: who.try_into().unwrap(),
                    nonce,
                    signature_expiration_ledger: self.env.ledger().sequence() + 10,
                    signature: ScVal::Void,
                },
                delegates: delegates.try_into().unwrap(),
            }),
            root_invocation: self.invocation(&root, under),
        }]);
    }

    /// Posts `terms` with a signature of `signers` for the treasury.
    fn post_as(&self, signers: &[&Address], asset: &Address, delivery_secs: u64, terms: &desk::Terms) -> Option<u64> {
        let e = &self.env;
        let cash = terms.units * terms.price / USD;
        let locked = cash + (cash * terms.bond_bps as i128 + 9_999) / 10_000;
        let args = (self.treasury.clone(), asset.clone(), delivery_secs, terms.clone()).into_val(e);
        let paid = (self.treasury.clone(), self.desk.clone(), locked).into_val(e);
        self.sign(&self.treasury, signers, (&self.desk, "post_signed_offer", args), &[(&self.usdc, "transfer", paid)]);
        let before = self.usdc(&self.treasury);
        let posted = self.desk().try_post_signed_offer(&self.treasury, asset, &delivery_secs, terms).ok().map(|r| r.unwrap());
        assert_eq!(before - self.usdc(&self.treasury), if posted.is_some() { locked } else { 0 });
        posted
    }
    fn post(&self, terms: &desk::Terms) -> Option<u64> {
        self.post_as(&[&self.key], &self.shares, HOUR, terms)
    }
    /// One call that only the treasury must sign, signed by `signer`.
    fn call_as(&self, signer: &Address, id: &Address, f: &str, args: Vec<Val>) -> bool {
        self.sign(&self.treasury, &[signer], (id, f, args.clone()), &[]);
        self.env.try_invoke_contract::<Val, soroban_sdk::Error>(id, &Symbol::new(&self.env, f), args).is_ok()
    }
    /// The seller sells one lot into `offer` and pays to get it back.
    fn sold_and_asked(&self, offer: u64) -> u64 {
        self.env.mock_all_auths();
        let repo = self.desk().sell(&self.seller, &offer, &LOT, &self.seller);
        self.desk().request_return(&repo, &(1_100 * USD));
        self.env.set_auths(&[]);
        repo
    }
    fn deliver_as(&self, signer: &Address, repo: u64) -> bool {
        let e = &self.env;
        let moved = (self.treasury.clone(), self.seller.clone(), LOT).into_val(e);
        self.sign(&self.treasury, &[signer], (&self.desk, "deliver", vec![e, repo.into_val(e)]), &[(&self.shares, "transfer", moved)]);
        self.desk().try_deliver(&repo).is_ok()
    }
}

#[test]
fn a_limited_key_runs_a_repo_from_offer_to_delivery() {
    let w = World::new();
    let offer = w.post(&w.terms()).unwrap();
    assert_eq!(w.client().limits(&w.key).unwrap().cash, LOCKED);
    let repo = w.sold_and_asked(offer);
    assert_eq!(w.held(&w.treasury), 6 * LOT);
    assert!(w.deliver_as(&w.key, repo));
    assert_eq!((w.held(&w.treasury), w.held(&w.seller), w.held(&w.desk)), (5 * LOT, 5 * LOT, 0));
    assert_eq!(w.desk().repo(&repo).status, RepoStatus::Repurchased);
    // Getting paid is the owner's: the key cannot take the credit out.
    let args = || vec![&w.env, w.treasury.to_val()];
    assert!(!w.call_as(&w.key, &w.desk, "withdraw", args()));
    assert!(w.call_as(&w.owner, &w.desk, "withdraw", args()));
    assert!(w.usdc(&w.treasury) > 10_000 * USD);
}

#[test]
fn an_offer_outside_the_limits_is_refused() {
    let w = World::new();
    type Change = fn(&mut desk::Terms);
    let changes: [(&str, Change); 6] = [
        // A whole dollar, so that the desk rounds nothing and only the limit can refuse it.
        ("price", |t| t.price += USD),
        ("rate", |t| t.rate_bps = 399),
        ("bond", |t| t.bond_bps = 201),
        ("term", |t| t.term_secs += 1),
        ("grace", |t| t.grace_secs += 1),
        // The desk allows seven days from now, the key stops an hour earlier.
        ("offer end", |t| t.expires_at = START + WEEK),
    ];
    w.env.mock_all_auths();
    w.client().allow(&w.key, &Limits { until: START + WEEK - HOUR, ..w.limits() });
    for (name, change) in changes {
        let mut terms = w.terms();
        change(&mut terms);
        assert_eq!(w.post(&terms), None, "{name}");
    }
    assert_eq!(w.client().limits(&w.key).unwrap().cash, 2 * LOCKED);
    assert!(w.post(&w.terms()).is_some());

    // The window to deliver, and the asset.
    w.env.mock_all_auths();
    w.client().allow(&w.key, &Limits { min_delivery_secs: 2 * HOUR, ..w.limits() });
    assert_eq!(w.post(&w.terms()), None);
    w.env.mock_all_auths();
    w.client().allow(&w.key, &Limits { asset: Address::generate(&w.env), ..w.limits() });
    assert_eq!(w.post(&w.terms()), None);
}

#[test]
fn the_cash_limit_counts_every_offer_and_its_bond() {
    let w = World::new();
    w.env.mock_all_auths();
    w.client().allow(&w.key, &Limits { cash: 2 * LOCKED - 1, ..w.limits() });
    assert!(w.post(&w.terms()).is_some());
    w.at(START + 1);
    assert_eq!(w.post(&w.terms()), None);
    assert_eq!(w.client().limits(&w.key).unwrap().cash, LOCKED - 1);
}

#[test]
fn a_key_stops_at_its_date_and_when_it_is_revoked() {
    let w = World::new();
    let repo = w.sold_and_asked(w.post(&w.terms()).unwrap());
    w.at(START + WEEK);
    let last = desk::Terms { expires_at: START + WEEK, ..w.terms() };
    // The desk wants an offer to end later than now, so the key's last second is of no use.
    assert_eq!(w.post(&last), None);
    w.at(START + WEEK - 1);
    assert!(w.post(&last).is_some());
    // A key past its date posts nothing and still delivers what it owes.
    w.at(START + WEEK + 1);
    assert_eq!(w.post(&last), None);
    assert_eq!(w.post(&w.terms()), None);
    assert!(w.deliver_as(&w.key, repo));

    w.at(START);
    let args = vec![&w.env, w.key.to_val()];
    w.sign(&w.owner, &[], (&w.treasury, "revoke", args), &[]);
    w.client().revoke(&w.key);
    assert_eq!(w.client().limits(&w.key), None);
    assert_eq!(w.post(&w.terms()), None);
}

#[test]
fn only_one_known_signer_who_signed_is_accepted() {
    let w = World::new();
    let stranger = w.env.register(person::Person, (true,));
    for signers in [&[&stranger][..], &[], &[&w.key, &stranger], &[&w.key, &w.owner]] {
        assert_eq!(w.post_as(signers, &w.shares, HOUR, &w.terms()), None);
    }
    // Naming the owner, or an allowed key, is not enough. They must sign.
    let silent = w.env.register(person::Person, (false,));
    w.env.mock_all_auths();
    w.client().allow(&silent, &w.limits());
    assert_eq!(w.post_as(&[&silent], &w.shares, HOUR, &w.terms()), None);
    let other = w.env.register(Treasury, (silent.clone(), w.desk.clone(), w.usdc.clone()));
    let paid: Vec<Val> = (other.clone(), w.key.clone(), 0i128).into_val(&w.env);
    w.sign(&other, &[&silent], (&w.usdc, "transfer", paid), &[]);
    assert!(TokenClient::new(&w.env, &w.usdc).try_transfer(&other, &w.key, &0).is_err());
}

#[test]
fn a_limited_key_can_do_nothing_else() {
    let w = World::new();
    let e = &w.env;
    let offer = w.post(&w.terms()).unwrap();
    let to = |who: &Address| -> Vec<Val> { (w.treasury.clone(), who.clone(), 1i128).into_val(e) };
    let calls: [Call; 6] = [
        (&w.usdc, "transfer", to(&w.key)),
        // Cash sent to the desk outside an offer would be lost.
        (&w.usdc, "transfer", to(&w.desk)),
        (&w.usdc, "approve", (w.treasury.clone(), w.key.clone(), 1i128, 5_000u32).into_val(e)),
        (&w.shares, "transfer", to(&w.seller)),
        (&w.desk, "cancel_offer", vec![e, offer.into_val(e)]),
        (&w.desk, "sell", (w.treasury.clone(), offer, LOT, w.key.clone()).into_val(e)),
    ];
    for (id, f, args) in calls {
        assert!(!w.call_as(&w.key, id, f, args), "{f}");
    }
    assert!(w.call_as(&w.owner, &w.desk, "cancel_offer", vec![e, offer.into_val(e)]));
    assert!(w.call_as(&w.owner, &w.usdc, "transfer", to(&w.owner)));
}

/// The host matches a signed call against the real one, so most of these could not
/// go through anyway. The account must not depend on that.
#[test]
fn a_limited_key_signs_only_the_two_calls_as_the_desk_makes_them() {
    let w = World::new();
    let e = &w.env;
    let call = |id: &Address, f: &str, args: Vec<Val>| {
        Context::Contract(ContractContext { contract: id.clone(), fn_name: Symbol::new(e, f), args })
    };
    let by = |who: &Address, f: &str| call(&w.desk, f, (who.clone(), w.shares.clone(), HOUR, w.terms()).into_val(e));
    let post = |f: &str| by(&w.treasury, f);
    let pay = |id: &Address, f: &str, to: &Address, amount: i128| call(id, f, (w.treasury.clone(), to.clone(), amount).into_val(e));
    let check = |contexts: Vec<Context>| e.as_contract(&w.treasury, || spend(e, &w.key, &contexts));
    let paid = || pay(&w.usdc, "transfer", &w.desk, LOCKED);

    assert_eq!(check(vec![e, post("post_signed_offer"), paid()]), Ok(()));
    let no = Err(Error::NotAllowed);
    assert_eq!(check(vec![e]), no);
    assert_eq!(check(vec![e, post("post_signed_offer")]), no);
    assert_eq!(check(vec![e, post("post_signed_offer"), paid(), paid()]), no);
    assert_eq!(check(vec![e, paid(), post("post_signed_offer")]), no);
    assert_eq!(check(vec![e, post("post_offer"), paid()]), no);
    assert_eq!(check(vec![e, post("post_signed_offer"), pay(&w.shares, "transfer", &w.desk, LOCKED)]), no);
    assert_eq!(check(vec![e, post("post_signed_offer"), pay(&w.usdc, "transfer", &w.key, LOCKED)]), no);
    assert_eq!(check(vec![e, post("post_signed_offer"), pay(&w.usdc, "approve", &w.desk, LOCKED)]), no);
    assert_eq!(check(vec![e, post("post_signed_offer"), pay(&w.usdc, "transfer", &w.desk, -1)]), Err(Error::OverLimit));
    assert_eq!(check(vec![e, call(&w.desk, "post_signed_offer", vec![e]), paid()]), no);
    assert_eq!(check(vec![e, by(&w.seller, "post_signed_offer"), paid()]), no);
    e.ledger().with_mut(|l| l.timestamp = START + WEEK + 1);
    assert_eq!(check(vec![e, post("post_signed_offer"), paid()]), Err(Error::KeyExpired));
    e.ledger().with_mut(|l| l.timestamp = START);
    // A contract of the thief's own, with the function names of the desk.
    let fake = Address::generate(e);
    let args = (w.treasury.clone(), w.shares.clone(), HOUR, w.terms()).into_val(e);
    assert_eq!(check(vec![e, call(&fake, "post_signed_offer", args), paid()]), no);
    let stolen = || pay(&w.shares, "transfer", &w.key, LOT);
    assert_eq!(check(vec![e, call(&w.desk, "deliver", vec![e, 1u64.into_val(e)]), stolen()]), Ok(()));
    assert_eq!(check(vec![e, call(&fake, "deliver", vec![e, 1u64.into_val(e)]), stolen()]), no);
}

#[test]
fn a_limited_key_does_not_work_on_another_desk() {
    let mut w = World::new();
    let ours = core::mem::replace(&mut w.desk, w.env.register(Desk, (w.usdc.clone(),)));
    assert_eq!(w.post(&w.terms()), None);
    w.desk = ours;
    assert!(w.post(&w.terms()).is_some());
}

#[test]
fn a_limited_key_delivers_only_the_asset_it_trades() {
    let w = World::new();
    let repo = w.sold_and_asked(w.post(&w.terms()).unwrap());
    w.env.mock_all_auths();
    w.client().allow(&w.key, &Limits { asset: Address::generate(&w.env), ..w.limits() });
    assert!(!w.deliver_as(&w.key, repo));
    assert!(w.deliver_as(&w.owner, repo));
}

#[test]
fn only_the_owner_sets_limits_and_only_sound_ones() {
    let w = World::new();
    let args: Vec<Val> = (w.key.clone(), w.limits()).into_val(&w.env);
    w.sign(&w.key, &[], (&w.treasury, "allow", args), &[]);
    assert!(w.client().try_allow(&w.key, &w.limits()).is_err());
    let args = vec![&w.env, w.key.to_val()];
    w.sign(&w.key, &[], (&w.treasury, "revoke", args), &[]);
    assert!(w.client().try_revoke(&w.key).is_err());

    w.env.mock_all_auths();
    let bad = |key: &Address, limits: Limits| assert_eq!(w.client().try_allow(key, &limits), Err(Ok(Error::BadLimits)));
    bad(&w.owner, w.limits());
    bad(&w.treasury, w.limits());
    bad(&w.key, Limits { cash: 0, ..w.limits() });
    bad(&w.key, Limits { max_price: 0, ..w.limits() });
    bad(&w.key, Limits { until: START, ..w.limits() });
}
