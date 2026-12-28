//! A treasury's own account on the desk. The owner key can do anything with it. A
//! limited key posts offers inside bounds that the owner set, signs sold shares
//! back, and can do nothing else.
//!
//! Neither key signs for this contract: a transaction attaches one of them as a
//! delegated signer (CAP-71), and `__check_auth` passes the question on to it.
#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    symbol_short, Address, Env, Symbol, TryFromVal, Val, Vec,
};

const DAY: u32 = 17_280;
const TTL_LOW: u32 = 45 * DAY;
const TTL_HIGH: u32 = 120 * DAY;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    OneSigner = 501,
    UnknownKey = 502,
    KeyExpired = 503,
    NotAllowed = 504,
    OutsideLimits = 505,
    OverLimit = 506,
    BadLimits = 507,
}

/// The offer terms of the desk, field for field.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub price: i128,
    pub rate_bps: u32,
    pub term_secs: u64,
    pub grace_secs: u64,
    pub bond_bps: u32,
    pub min_units: i128,
    pub units: i128,
    pub expires_at: u64,
}

/// What one key may do. Without the bounds on the terms, a stolen key could buy
/// shares from its thief at any price, or stake half the cash as a bond and fail.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Limits {
    pub asset: Address,
    /// Cash the key may still lock, bonds included. It only goes down.
    pub cash: i128,
    pub max_price: i128,
    pub min_rate_bps: u32,
    pub max_bond_bps: u32,
    /// Term and grace together.
    pub max_term_secs: u64,
    pub min_delivery_secs: u64,
    /// The last moment to post, and the latest end of any offer.
    pub until: u64,
}

#[contracttype]
enum Key {
    Owner,
    Desk,
    Cash,
    Limits(Address),
}

#[contractevent]
pub struct KeyAllowed {
    #[topic]
    pub key: Address,
    pub limits: Limits,
}

#[contractevent]
pub struct KeyRevoked {
    #[topic]
    pub key: Address,
}

#[contract]
pub struct Treasury;

#[contractimpl]
impl Treasury {
    pub fn __constructor(env: Env, owner: Address, desk: Address, cash: Address) {
        let store = env.storage().instance();
        store.set(&Key::Owner, &owner);
        store.set(&Key::Desk, &desk);
        store.set(&Key::Cash, &cash);
    }

    /// Sets what `key` may do, in place of anything it was allowed before.
    pub fn allow(env: Env, key: Address, limits: Limits) -> Result<(), Error> {
        let owner = Self::owner(env.clone());
        owner.require_auth();
        if key == owner
            || key == env.current_contract_address()
            || limits.cash <= 0
            || limits.max_price <= 0
            || limits.until <= env.ledger().timestamp()
        {
            return Err(Error::BadLimits);
        }
        save(&env, &key, &limits);
        KeyAllowed { key, limits }.publish(&env);
        Ok(())
    }

    pub fn revoke(env: Env, key: Address) {
        Self::owner(env.clone()).require_auth();
        env.storage().persistent().remove(&Key::Limits(key.clone()));
        KeyRevoked { key }.publish(&env);
    }

    pub fn limits(env: Env, key: Address) -> Option<Limits> {
        env.storage().persistent().get(&Key::Limits(key))
    }

    pub fn owner(env: Env) -> Address {
        env.storage().instance().get(&Key::Owner).unwrap()
    }

    pub fn desk(env: Env) -> Address {
        env.storage().instance().get(&Key::Desk).unwrap()
    }

    pub fn cash(env: Env) -> Address {
        env.storage().instance().get(&Key::Cash).unwrap()
    }
}

#[contractimpl]
impl CustomAccountInterface for Treasury {
    type Signature = ();
    type Error = Error;

    fn __check_auth(
        env: Env,
        _payload: Hash<32>,
        _signature: (),
        contexts: Vec<Context>,
    ) -> Result<(), Error> {
        env.storage().instance().extend_ttl(TTL_LOW, TTL_HIGH);
        let signers = env.custom_account().get_delegated_signers();
        let signer = match signers.first() {
            Some(s) if signers.len() == 1 => s,
            _ => return Err(Error::OneSigner),
        };
        if signer != Self::owner(env.clone()) {
            spend(&env, &signer, &contexts)?;
        }
        // The list above is whatever the caller attached. Only this call proves
        // that the signer signed.
        env.custom_account().delegate_auth(&signer);
        Ok(())
    }
}

/// A limited key signs one of two calls on the desk, each with the one transfer
/// that the desk makes in it. The desk call comes first: it is the root, so the
/// transfer cannot be used outside it.
fn spend(env: &Env, key: &Address, contexts: &Vec<Context>) -> Result<(), Error> {
    let mut limits = Treasury::limits(env.clone(), key.clone()).ok_or(Error::UnknownKey)?;
    let desk = Treasury::desk(env.clone());
    let (call, moved) = match (contexts.len(), contexts.get(0), contexts.get(1)) {
        (2, Some(Context::Contract(a)), Some(Context::Contract(b))) => (a, b),
        _ => return Err(Error::NotAllowed),
    };
    if call.contract != desk || moved.fn_name != symbol_short!("transfer") {
        return Err(Error::NotAllowed);
    }
    if call.fn_name == Symbol::new(env, "deliver") {
        // The desk names the repo, the seller and the share count. A key past its date
        // still delivers what it owes: a missed delivery costs the bond.
        return if moved.contract == limits.asset { Ok(()) } else { Err(Error::NotAllowed) };
    }
    if call.fn_name != Symbol::new(env, "post_signed_offer")
        || moved.contract != Treasury::cash(env.clone())
        || arg::<Address>(env, &moved, 1)? != desk
        || arg::<Address>(env, &call, 0)? != env.current_contract_address()
    {
        return Err(Error::NotAllowed);
    }
    if env.ledger().timestamp() > limits.until {
        return Err(Error::KeyExpired);
    }
    let terms: Terms = arg(env, &call, 3)?;
    if arg::<Address>(env, &call, 1)? != limits.asset
        || arg::<u64>(env, &call, 2)? < limits.min_delivery_secs
        || terms.price > limits.max_price
        || terms.rate_bps < limits.min_rate_bps
        || terms.bond_bps > limits.max_bond_bps
        || terms.term_secs.saturating_add(terms.grace_secs) > limits.max_term_secs
        || terms.expires_at > limits.until
    {
        return Err(Error::OutsideLimits);
    }
    let amount: i128 = arg(env, &moved, 2)?;
    if amount <= 0 || amount > limits.cash {
        return Err(Error::OverLimit);
    }
    limits.cash -= amount;
    save(env, key, &limits);
    Ok(())
}

fn arg<T: TryFromVal<Env, Val>>(env: &Env, call: &ContractContext, at: u32) -> Result<T, Error> {
    call.args
        .get(at)
        .and_then(|v| T::try_from_val(env, &v).ok())
        .ok_or(Error::NotAllowed)
}

fn save(env: &Env, key: &Address, limits: &Limits) {
    let store = env.storage().persistent();
    let at = Key::Limits(key.clone());
    store.set(&at, limits);
    store.extend_ttl(&at, TTL_LOW, TTL_HIGH);
}

#[cfg(test)]
mod test;
