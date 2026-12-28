//! Auditor keys for the confidential cash. Anyone can add their own auditor and
//! name its id when they register an account. No key can be replaced.
#![no_std]

use soroban_sdk::{contract, contractimpl, symbol_short, BytesN, Env, Symbol};
use stellar_confidential::auditor::storage;

const DAY: u32 = 17_280;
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
        env.storage().instance().extend_ttl(45 * DAY, 120 * DAY);
        storage::get_key(&env, auditor_id)
    }
}

#[cfg(test)]
mod test {
    use super::*;

    fn generator(env: &Env) -> BytesN<64> {
        stellar_contract_utils::crypto::grumpkin::Grumpkin::generator(env)
    }

    #[test]
    fn keys_get_their_own_id_and_stay() {
        let env = Env::default();
        let keys = AuditorKeysClient::new(&env, &env.register(AuditorKeys, ()));
        let other = stellar_contract_utils::crypto::grumpkin::Grumpkin::neg(&env, &generator(&env));
        assert_eq!(keys.add_key(&generator(&env)), 0);
        assert_eq!(keys.add_key(&other), 1);
        assert_eq!(keys.get_key(&0), generator(&env));
        assert_eq!(keys.get_key(&1), other);
        assert!(keys.try_get_key(&2).is_err());
    }

    #[test]
    fn a_point_off_the_curve_is_refused() {
        let env = Env::default();
        let keys = AuditorKeysClient::new(&env, &env.register(AuditorKeys, ()));
        assert!(keys.try_add_key(&BytesN::from_array(&env, &[7; 64])).is_err());
        assert!(keys.try_add_key(&BytesN::from_array(&env, &[0; 64])).is_err());
        assert_eq!(keys.add_key(&generator(&env)), 0);
    }
}
