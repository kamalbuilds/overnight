//! Auditor keys for the confidential cash. Anyone can add their own auditor and
//! name its id when they register an account. No key can be replaced.
#![no_std]

use soroban_sdk::{contract, contractimpl, symbol_short, BytesN, Env, Symbol};
use stellar_confidential::auditor::storage;

const NEXT: Symbol = symbol_short!("next");

#[contract]
pub struct AuditorKeys;

#[contractimpl]
impl AuditorKeys {
    /// Stores a Grumpkin public key and returns its id. The key is checked to be
    /// on the curve.
    pub fn add_key(env: Env, point: BytesN<64>) -> u32 {
        let id: u32 = env.storage().instance().get(&NEXT).unwrap_or(0);
        storage::register_key(&env, id, &point);
        env.storage().instance().set(&NEXT, &(id + 1));
        id
    }

    pub fn get_key(env: Env, auditor_id: u32) -> BytesN<64> {
        storage::get_key(&env, auditor_id)
    }
}
