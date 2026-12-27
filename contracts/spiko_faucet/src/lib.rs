//! Testnet only. Holds WLISTER and MINTER on this project's own deployment of
//! Spiko's permission manager and token, so anyone can try Signed delivery:
//! whoever signs for themself is allowlisted and minted a fixed amount, once.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    symbol_short, Address, Env, Symbol,
};

const DAY: u32 = 17_280;
const TTL_LOW: u32 = 30 * DAY;
const TTL_HIGH: u32 = 120 * DAY;

#[contractclient(name = "PermissionManagerClient")]
pub trait PermissionManager {
    fn grant_role(caller: Address, account: Address, role: Symbol);
}

#[contractclient(name = "SpikoTokenClient")]
pub trait SpikoToken {
    fn mint(account: Address, amount: i128, caller: Address);
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyClaimed = 301,
    DeskRefused = 302,
}

#[contracttype]
pub enum Key {
    Token,
    Manager,
    Desk,
    Amount,
    Claimed(Address),
}

#[contractevent]
pub struct Claimed {
    #[topic]
    pub who: Address,
    pub amount: i128,
}

#[contract]
pub struct SpikoFaucet;

#[contractimpl]
impl SpikoFaucet {
    pub fn __constructor(env: Env, token: Address, manager: Address, desk: Address, amount: i128) {
        let store = env.storage().instance();
        store.set(&Key::Token, &token);
        store.set(&Key::Manager, &manager);
        store.set(&Key::Desk, &desk);
        store.set(&Key::Amount, &amount);
    }

    /// Allowlists `who` on the token and mints it the fixed amount. A claim is
    /// recorded once, so an address the token admin later removes stays removed.
    pub fn claim(env: Env, who: Address) -> Result<(), Error> {
        who.require_auth();
        // The desk must never be able to hold shares.
        if who == Self::desk(env.clone()) {
            return Err(Error::DeskRefused);
        }
        let key = Key::Claimed(who.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyClaimed);
        }
        env.storage().persistent().set(&key, &true);
        env.storage().persistent().extend_ttl(&key, TTL_LOW, TTL_HIGH);
        env.storage().instance().extend_ttl(TTL_LOW, TTL_HIGH);

        let faucet = env.current_contract_address();
        let amount = Self::amount(env.clone());
        PermissionManagerClient::new(&env, &Self::manager(env.clone())).grant_role(
            &faucet,
            &who,
            &symbol_short!("WLISTED"),
        );
        SpikoTokenClient::new(&env, &Self::token(env.clone())).mint(&who, &amount, &faucet);
        Claimed { who, amount }.publish(&env);
        Ok(())
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&Key::Token).unwrap()
    }

    pub fn manager(env: Env) -> Address {
        env.storage().instance().get(&Key::Manager).unwrap()
    }

    pub fn desk(env: Env) -> Address {
        env.storage().instance().get(&Key::Desk).unwrap()
    }

    pub fn amount(env: Env) -> i128 {
        env.storage().instance().get(&Key::Amount).unwrap()
    }

    pub fn has_claimed(env: Env, who: Address) -> bool {
        env.storage().persistent().has(&Key::Claimed(who))
    }
}

#[cfg(test)]
mod test;
