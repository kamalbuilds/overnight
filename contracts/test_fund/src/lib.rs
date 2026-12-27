//! Testnet-only share issuer. Admin of a share SAC whose classic issuer is
//! AUTH_REQUIRED, REVOCABLE and CLAWBACK. Every call is signed by the account it
//! touches, so nobody can approve or freeze anyone else.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token::StellarAssetClient,
    Address, Env,
};

const DAY: u32 = 17_280;
const TTL_LOW: u32 = 30 * DAY;
const TTL_HIGH: u32 = 120 * DAY;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyOnboarded = 201,
    NotOnboarded = 202,
}

#[contracttype]
pub enum Key {
    Share,
    Grant,
    Onboarded(Address),
}

#[contractevent]
pub struct Onboarded {
    #[topic]
    pub who: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Frozen {
    #[topic]
    pub who: Address,
}

#[contractevent]
pub struct Unfrozen {
    #[topic]
    pub who: Address,
}

#[contract]
pub struct TestFund;

#[contractimpl]
impl TestFund {
    pub fn __constructor(env: Env, share: Address, grant: i128) {
        env.storage().instance().set(&Key::Share, &share);
        env.storage().instance().set(&Key::Grant, &grant);
    }

    pub fn onboard(env: Env, who: Address) -> Result<(), Error> {
        who.require_auth();
        let key = Key::Onboarded(who.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyOnboarded);
        }
        env.storage().persistent().set(&key, &true);
        env.storage().persistent().extend_ttl(&key, TTL_LOW, TTL_HIGH);
        env.storage().instance().extend_ttl(TTL_LOW, TTL_HIGH);
        let amount = Self::grant(env.clone());
        let share = StellarAssetClient::new(&env, &Self::share(env.clone()));
        share.set_authorized(&who, &true);
        share.mint(&who, &amount);
        Onboarded { who, amount }.publish(&env);
        Ok(())
    }

    pub fn freeze(env: Env, who: Address) -> Result<(), Error> {
        Self::set_own(&env, &who, false)?;
        Frozen { who }.publish(&env);
        Ok(())
    }

    pub fn unfreeze(env: Env, who: Address) -> Result<(), Error> {
        Self::set_own(&env, &who, true)?;
        Unfrozen { who }.publish(&env);
        Ok(())
    }

    pub fn share(env: Env) -> Address {
        env.storage().instance().get(&Key::Share).unwrap()
    }

    pub fn grant(env: Env) -> i128 {
        env.storage().instance().get(&Key::Grant).unwrap()
    }

    pub fn is_onboarded(env: Env, who: Address) -> bool {
        env.storage().persistent().has(&Key::Onboarded(who))
    }

    fn set_own(env: &Env, who: &Address, authorized: bool) -> Result<(), Error> {
        who.require_auth();
        env.storage().instance().extend_ttl(TTL_LOW, TTL_HIGH);
        let key = Key::Onboarded(who.clone());
        if !env.storage().persistent().has(&key) {
            return Err(Error::NotOnboarded);
        }
        env.storage().persistent().extend_ttl(&key, TTL_LOW, TTL_HIGH);
        StellarAssetClient::new(env, &Self::share(env.clone())).set_authorized(who, &authorized);
        Ok(())
    }
}

#[cfg(test)]
mod test;
