//! Real proofs from the app's prover (`web/e2e/proof-fixture.mjs`) against the
//! pinned keys.
extern crate std;
use super::*;

macro_rules! bytes {
    ($env:expr, $path:literal) => {
        Bytes::from_slice($env, include_bytes!($path))
    };
}

fn keys(env: &Env) -> Vec<Bytes> {
    soroban_sdk::vec![
        env,
        bytes!(env, "../keys/register.vk.bin"),
        bytes!(env, "../keys/withdraw.vk.bin"),
        bytes!(env, "../keys/transfer.vk.bin"),
        bytes!(env, "../keys/spender_transfer.vk.bin"),
        bytes!(env, "../keys/set_spender.vk.bin"),
    ]
}

fn client(env: &Env) -> ProofKeysClient<'_> {
    env.cost_estimate().budget().reset_unlimited();
    ProofKeysClient::new(env, &env.register(ProofKeys, (keys(env),)))
}

#[test]
fn a_real_transfer_proof_holds_for_its_own_inputs_only() {
    let env = Env::default();
    let c = client(&env);
    let proof = bytes!(&env, "../fixtures/transfer.proof.bin");
    let inputs = bytes!(&env, "../fixtures/transfer.inputs.bin");
    assert!(c.verify_proof(&CircuitType::Transfer, &inputs, &proof));

    // One changed bit in each 32 byte input: the commitments, keys and token.
    for limb in 0..inputs.len() / 32 {
        let at = limb * 32 + 31;
        let mut other = inputs.clone();
        other.set(at, inputs.get_unchecked(at) ^ 1);
        assert!(!matches!(c.try_verify_proof(&CircuitType::Transfer, &other, &proof), Ok(Ok(true))), "input {limb}");
    }
    let mut forged = proof.clone();
    forged.set(proof.len() - 1, proof.get_unchecked(proof.len() - 1) ^ 1);
    assert!(!matches!(c.try_verify_proof(&CircuitType::Transfer, &inputs, &forged), Ok(Ok(true))));
}

#[test]
fn a_proof_does_not_pass_as_another_circuit() {
    let env = Env::default();
    let c = client(&env);
    let proof = bytes!(&env, "../fixtures/transfer.proof.bin");
    let inputs = bytes!(&env, "../fixtures/transfer.inputs.bin");
    for circuit in CIRCUITS.into_iter().filter(|c| !matches!(c, CircuitType::Transfer)) {
        assert!(!matches!(c.try_verify_proof(&circuit, &inputs, &proof), Ok(Ok(true))));
    }
}

#[test]
fn every_circuit_has_the_key_given_at_deployment() {
    let env = Env::default();
    let c = client(&env);
    for (circuit, key) in CIRCUITS.into_iter().zip(keys(&env).iter()) {
        assert_eq!(c.get_verification_key(&circuit), key);
    }
}
