//! Against Spiko's own token and permission manager, built from their source by
//! scripts/build-spiko.sh.
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    vec, IntoVal, String, Val, Vec,
};

const AMOUNT: i128 = 1_000 * 100_000;

fn wasm(name: &str) -> std::vec::Vec<u8> {
    let path = std::format!("{}/../../target/spiko/{}.wasm", env!("CARGO_MANIFEST_DIR"), name);
    std::fs::read(&path).unwrap_or_else(|e| {
        panic!("{}: {}. Run scripts/build-spiko.sh first: these tests use Spiko's contracts.", path, e)
    })
}

struct World {
    env: Env,
    admin: Address,
    token: Address,
    manager: Address,
    desk: Address,
    faucet: Address,
}

impl World {
    fn new() -> World {
        let env = Env::default();
        let admin = Address::generate(&env);
        let manager = env.register(wasm("permission_manager").as_slice(), (admin.clone(),));
        let token = env.register(
            wasm("token").as_slice(),
            (
                admin.clone(),
                String::from_str(&env, "Test USTBL"),
                String::from_str(&env, "tUSTBL"),
                5u32,
            ),
        );
        let desk = Address::generate(&env);
        let faucet = env.register(
            SpikoFaucet,
            (token.clone(), manager.clone(), desk.clone(), AMOUNT),
        );
        let w = World { env, admin, token, manager, desk, faucet };
        w.admin_call(&w.token, "set_permission_manager", vec![&w.env, w.manager.into_val(&w.env)]);
        w.role("grant_role", &w.admin, "PAUSER");
        w.role("grant_role", &w.faucet, "WLISTER");
        w.role("grant_role", &w.faucet, "MINTER");
        w
    }

    fn client(&self) -> SpikoFaucetClient<'_> {
        SpikoFaucetClient::new(&self.env, &self.faucet)
    }

    /// One call with every auth mocked, then no auth again.
    fn admin_call(&self, id: &Address, f: &str, args: Vec<Val>) {
        self.env.mock_all_auths();
        self.env.invoke_contract::<Val>(id, &Symbol::new(&self.env, f), args);
        self.env.set_auths(&[]);
    }

    fn role(&self, f: &str, who: &Address, role: &str) {
        let env = &self.env;
        self.admin_call(
            &self.manager,
            f,
            vec![
                env,
                self.admin.into_val(env),
                who.into_val(env),
                Symbol::new(env, role).into_val(env),
            ],
        );
    }

    fn allowlisted(&self, who: &Address) -> bool {
        let env = &self.env;
        let role: Option<u32> = env.invoke_contract(
            &self.manager,
            &Symbol::new(env, "has_role"),
            vec![env, who.into_val(env), Symbol::new(env, "WLISTED").into_val(env)],
        );
        role.is_some()
    }

    fn balance(&self, who: &Address) -> i128 {
        let env = &self.env;
        env.invoke_contract(
            &self.token,
            &Symbol::new(env, "balance"),
            vec![env, who.into_val(env)],
        )
    }

    /// `claim(who)` with exactly one signature, `signer`'s.
    fn claim_signed_by(&self, who: &Address, signer: &Address) -> Result<(), Option<Error>> {
        let got = self
            .client()
            .mock_auths(&[MockAuth {
                address: signer,
                invoke: &MockAuthInvoke {
                    contract: &self.faucet,
                    fn_name: "claim",
                    args: (who,).into_val(&self.env),
                    sub_invokes: &[],
                },
            }])
            .try_claim(who);
        self.env.set_auths(&[]);
        match got {
            Ok(Ok(())) => Ok(()),
            Err(Ok(e)) => Err(Some(e)),
            _ => Err(None),
        }
    }

    fn untouched(&self, who: &Address) -> bool {
        !self.allowlisted(who) && self.balance(who) == 0 && !self.client().has_claimed(who)
    }
}

#[test]
fn one_signature_allowlists_and_mints_once() {
    let w = World::new();
    let who = Address::generate(&w.env);
    assert_eq!(w.claim_signed_by(&who, &who), Ok(()));
    assert!(w.allowlisted(&who));
    assert_eq!(w.balance(&who), AMOUNT);
    assert!(w.client().has_claimed(&who));

    assert_eq!(w.claim_signed_by(&who, &who), Err(Some(Error::AlreadyClaimed)));
    assert_eq!(w.balance(&who), AMOUNT);

    // The token admin's removal sticks: the faucet does not add the address back.
    w.role("revoke_role", &who, "WLISTED");
    assert_eq!(w.claim_signed_by(&who, &who), Err(Some(Error::AlreadyClaimed)));
    assert!(!w.allowlisted(&who));
}

#[test]
fn nobody_claims_for_someone_else() {
    let w = World::new();
    let who = Address::generate(&w.env);
    let other = Address::generate(&w.env);
    assert_eq!(w.claim_signed_by(&who, &other), Err(None));
    assert!(w.untouched(&who));
}

#[test]
fn the_desk_is_never_allowlisted() {
    let w = World::new();
    // Even if the desk's authorization were somehow given.
    assert_eq!(w.claim_signed_by(&w.desk, &w.desk), Err(Some(Error::DeskRefused)));
    assert!(w.untouched(&w.desk));
}

#[test]
fn a_failed_mint_leaves_no_allowlisting_and_no_claim() {
    let w = World::new();
    let who = Address::generate(&w.env);
    let admin = vec![&w.env, w.admin.into_val(&w.env)];

    w.admin_call(&w.token, "pause", admin.clone());
    assert_eq!(w.claim_signed_by(&who, &who), Err(None));
    assert!(w.untouched(&who));
    w.admin_call(&w.token, "unpause", admin);

    w.role("revoke_role", &w.faucet, "MINTER");
    assert_eq!(w.claim_signed_by(&who, &who), Err(None));
    assert!(w.untouched(&who));
    w.role("grant_role", &w.faucet, "MINTER");

    assert_eq!(w.claim_signed_by(&who, &who), Ok(()));
}
