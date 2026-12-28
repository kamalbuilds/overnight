//! USDC with hidden balances and transfer amounts: OpenZeppelin's confidential
//! token, with no admin, no freeze and no clawback of its own.
//!
//! One rule is added. A contract account receives only in a call that it made
//! itself. Otherwise a stranger could send dust to a repo, and the two parties
//! could no longer open its balance from what the repo stores.
#![no_std]

use soroban_sdk::{contract, contractimpl, Address, Bytes, Env, Executable};
use stellar_confidential::{
    storage, ConfidentialAccount, ConfidentialToken, Hooks, RegisterPayload, SetSpenderPayload,
    SpenderDelegation, SpenderTransferPayload, TransferPayload, WithdrawPayload,
};

pub struct AskedFor;

fn asked_for(to: &Address) {
    if !matches!(to.executable(), None | Some(Executable::Account)) {
        to.require_auth();
    }
}

const DAY: u32 = 17_280;

fn keep_alive(env: &Env) {
    env.storage().instance().extend_ttl(45 * DAY, 120 * DAY);
}

impl Hooks for AskedFor {
    fn on_register(env: &Env, _: &Address, _: u32, _: &RegisterPayload) {
        keep_alive(env);
    }
    fn on_deposit(_: &Env, _: &Address, to: &Address, _: i128) {
        asked_for(to);
    }
    fn on_merge(_: &Env, _: &Address) {}
    fn on_withdraw(_: &Env, _: &Address, _: &Address, _: i128, _: &WithdrawPayload) {}
    fn on_transfer(env: &Env, _: &Address, to: &Address, _: &TransferPayload) {
        keep_alive(env);
        asked_for(to);
    }
    fn on_spender_transfer(_: &Env, _: &Address, _: &Address, to: &Address, _: &SpenderTransferPayload) {
        asked_for(to);
    }
    fn on_set_spender(_: &Env, _: &Address, _: &Address, _: u32, _: &SetSpenderPayload) {}
    fn on_revoke_spender(_: &Env, _: &Address, _: &Address) {}
}

#[contract]
pub struct SealedCash;

#[contractimpl]
impl SealedCash {
    pub fn __constructor(env: Env, cash: Address, verifier: Address, auditor: Address) {
        storage::set_underlying_asset(&env, &cash);
        storage::set_verifier(&env, &verifier);
        storage::set_auditor(&env, &auditor);
        storage::set_address_as_field_element(&env);
    }
}

#[contractimpl(contracttrait)]
impl ConfidentialToken for SealedCash {
    type Hooks = AskedFor;
}
