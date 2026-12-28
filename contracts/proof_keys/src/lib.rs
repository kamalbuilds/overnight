//! Verification keys of OpenZeppelin's confidential token circuits.
//!
//! The keys are set once, by the constructor. Nobody can add or replace one, so
//! nobody can make a circuit accept a forged proof later.
#![no_std]

use soroban_sdk::{contract, contractimpl, Bytes, Env, Vec};
use stellar_confidential::verifier::{storage, CircuitType};

const DAY: u32 = 17_280;

const CIRCUITS: [CircuitType; 5] = [
    CircuitType::Register,
    CircuitType::Withdraw,
    CircuitType::Transfer,
    CircuitType::SpenderTransfer,
    CircuitType::SetSpender,
];

#[contract]
pub struct ProofKeys;

#[contractimpl]
impl ProofKeys {
    /// `keys` in the order of `CIRCUITS`.
    pub fn __constructor(env: Env, keys: Vec<Bytes>) {
        assert!(keys.len() == CIRCUITS.len() as u32);
        for (circuit, key) in CIRCUITS.into_iter().zip(keys.iter()) {
            storage::register_verification_key(&env, circuit, &key);
        }
    }

    pub fn verify_proof(env: Env, circuit_type: CircuitType, public_inputs: Bytes, proof: Bytes) -> bool {
        env.storage().instance().extend_ttl(45 * DAY, 120 * DAY);
        storage::verify_proof(&env, circuit_type, &public_inputs, &proof)
    }

    pub fn get_verification_key(env: Env, circuit_type: CircuitType) -> Bytes {
        storage::get_verification_key(&env, circuit_type)
    }
}

#[cfg(test)]
mod test;
