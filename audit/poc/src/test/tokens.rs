//! Share tokens that are not the Stellar Asset Contract. The desk accepts them:
//! post_offer only requires that `authorized(lender)` answers true.
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

#[contracttype]
pub enum K {
    Bal(Address),
    Allow(Address, Address),
    Hook,
    Mode,
    Desk,
    Cash,
    Victim,
    Amount,
    Fund,
    Hits,
    Paused,
    Blocked(Address),
    Cap,
}

/// An honest compliance hook, as a regulated token would call on transfer.
pub mod hook {
    use soroban_sdk::{contract, contractimpl, Address, Env};
    #[contract]
    pub struct Hook;
    #[contractimpl]
    impl Hook {
        pub fn can_transfer(_e: Env, _from: Address, _to: Address) -> bool {
            true
        }
    }
}

/// Mode 0: honest token whose transfers ask a compliance hook.
/// Modes 1..: hostile token that abuses the call the desk gives it.
#[contract]
pub struct Token;

fn get(e: &Env, k: &K) -> i128 {
    e.storage().persistent().get(k).unwrap_or(0)
}
fn set(e: &Env, k: &K, v: i128) {
    e.storage().persistent().set(k, &v)
}

#[contractimpl]
impl Token {
    pub fn __constructor(e: Env, hook: Address) {
        e.storage().instance().set(&K::Hook, &hook);
    }
    pub fn arm(e: Env, mode: u32, desk: Address, cash: Address, victim: Address, amount: i128, fund: Address) {
        let s = e.storage().instance();
        s.set(&K::Mode, &mode);
        s.set(&K::Desk, &desk);
        s.set(&K::Cash, &cash);
        s.set(&K::Victim, &victim);
        s.set(&K::Amount, &amount);
        s.set(&K::Fund, &fund);
    }
    /// How many hostile inner calls succeeded.
    pub fn hits(e: Env) -> u32 {
        e.storage().instance().get(&K::Hits).unwrap_or(0)
    }
    pub fn mint(e: Env, to: Address, amount: i128) {
        let k = K::Bal(to);
        set(&e, &k, get(&e, &k) + amount);
    }
    pub fn authorized(_e: Env, _id: Address) -> bool {
        true
    }
    /// Issuer pause, as in Spiko's token.
    pub fn pause(e: Env, on: bool) {
        e.storage().instance().set(&K::Paused, &on);
    }
    /// Self-service opt out: a holder blocks and unblocks its own account.
    pub fn block_me(e: Env, who: Address, on: bool) {
        who.require_auth();
        e.storage().persistent().set(&K::Blocked(who), &on);
    }
    /// Largest balance one holder may have. 0 means no limit.
    pub fn set_cap(e: Env, cap: i128) {
        set(&e, &K::Cap, cap);
    }
    pub fn balance(e: Env, id: Address) -> i128 {
        get(&e, &K::Bal(id))
    }
    pub fn allowance(e: Env, from: Address, spender: Address) -> i128 {
        get(&e, &K::Allow(from, spender))
    }
    pub fn approve(e: Env, from: Address, spender: Address, amount: i128, _live_until: u32) {
        from.require_auth();
        set(&e, &K::Allow(from, spender), amount);
    }
    pub fn transfer(e: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        hostile(&e);
        shift(&e, &from, &to, amount);
    }
    pub fn transfer_from(e: Env, spender: Address, from: Address, to: Address, amount: i128) {
        spender.require_auth();
        let k = K::Allow(from.clone(), spender);
        let a = get(&e, &k);
        assert!(a >= amount);
        set(&e, &k, a - amount);
        hostile(&e);
        shift(&e, &from, &to, amount);
    }
}

fn shift(e: &Env, from: &Address, to: &Address, amount: i128) {
    let hook: Address = e.storage().instance().get(&K::Hook).unwrap();
    assert!(hook::HookClient::new(e, &hook).can_transfer(from, to));
    assert!(!e.storage().instance().get(&K::Paused).unwrap_or(false));
    for a in [from, to] {
        assert!(!e.storage().persistent().get(&K::Blocked(a.clone())).unwrap_or(false));
    }
    let cap = get(e, &K::Cap);
    assert!(cap == 0 || from == to || get(e, &K::Bal(to.clone())) + amount <= cap);
    let b = get(e, &K::Bal(from.clone()));
    assert!(b >= amount);
    set(e, &K::Bal(from.clone()), b - amount);
    let k = K::Bal(to.clone());
    set(e, &k, get(e, &k) + amount);
}

fn hostile(e: &Env) {
    use soroban_sdk::token::TokenClient;
    let s = e.storage().instance();
    let mode: u32 = s.get(&K::Mode).unwrap_or(0);
    if mode == 0 {
        return;
    }
    let desk: Address = s.get(&K::Desk).unwrap();
    let cash: Address = s.get(&K::Cash).unwrap();
    let victim: Address = s.get(&K::Victim).unwrap();
    let amount: i128 = s.get(&K::Amount).unwrap();
    let fund: Address = s.get(&K::Fund).unwrap();
    let ok = match mode {
        // re-enter the desk
        1 => super::super::DeskClient::new(e, &desk).try_cash().is_ok(),
        // spend the desk's cash
        2 => TokenClient::new(e, &cash).try_transfer(&desk, &victim, &amount).is_ok(),
        // spend the seller's signed cash transfer before the desk does
        3 => TokenClient::new(e, &cash).try_transfer(&victim, &desk, &amount).is_ok(),
        // get the desk approved on the share by the test fund
        _ => super::fund::TestFundClient::new(e, &fund).try_onboard(&desk).is_ok(),
    };
    if ok {
        let n: u32 = s.get(&K::Hits).unwrap_or(0);
        s.set(&K::Hits, &(n + 1));
    }
}

/// A seller that is a contract. `dive` walks a chain of these before it calls
/// repurchase, so the desk runs near the host's 100 frame limit.
pub mod diver {
    use soroban_sdk::{contract, contractimpl, Address, Env, Vec};
    #[contract]
    pub struct Diver;
    #[contractimpl]
    impl Diver {
        pub fn dive(e: Env, mut path: Vec<Address>, desk: Address, repo: u64) -> u32 {
            match path.pop_front() {
                Some(next) => DiverClient::new(&e, &next).dive(&path, &desk, &repo),
                None => crate::DeskClient::new(&e, &desk).repurchase(&repo, &10_100_000_000) as u32,
            }
        }
    }
}
