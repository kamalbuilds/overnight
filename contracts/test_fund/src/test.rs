extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, IssuerFlags, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Env, IntoVal,
};

const GRANT: i128 = 1_000 * 10_000_000;

struct World {
    env: Env,
    fund: Address,
    share: Address,
}

/// The share is a real Stellar Asset Contract with the issuer flags on, and the
/// fund is its admin, as deployed.
fn world() -> World {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let issuer = sac.issuer();
    issuer.set_flag(IssuerFlags::RequiredFlag);
    issuer.set_flag(IssuerFlags::RevocableFlag);
    issuer.set_flag(IssuerFlags::ClawbackEnabledFlag);
    let fund = env.register(TestFund, (sac.address(), GRANT));
    StellarAssetClient::new(&env, &sac.address()).set_admin(&fund);
    World {
        share: sac.address(),
        fund,
        env,
    }
}

#[test]
fn onboard_authorizes_and_mints_once() {
    let w = world();
    let c = TestFundClient::new(&w.env, &w.fund);
    let share = StellarAssetClient::new(&w.env, &w.share);
    let who = Address::generate(&w.env);
    assert!(!share.authorized(&who));
    assert_eq!((c.grant(), c.share()), (GRANT, w.share.clone()));
    c.onboard(&who);
    assert!(share.authorized(&who) && c.is_onboarded(&who));
    assert_eq!(TokenClient::new(&w.env, &w.share).balance(&who), GRANT);
    assert_eq!(c.try_onboard(&who), Err(Ok(Error::AlreadyOnboarded)));
    assert_eq!(TokenClient::new(&w.env, &w.share).balance(&who), GRANT);
}

#[test]
fn freeze_and_unfreeze_need_an_onboarded_account() {
    let w = world();
    let c = TestFundClient::new(&w.env, &w.fund);
    let share = StellarAssetClient::new(&w.env, &w.share);
    let who = Address::generate(&w.env);
    assert_eq!(c.try_freeze(&who), Err(Ok(Error::NotOnboarded)));
    assert_eq!(c.try_unfreeze(&who), Err(Ok(Error::NotOnboarded)));
    assert!(!share.authorized(&who));
    c.onboard(&who);
    c.freeze(&who);
    assert!(!share.authorized(&who));
    c.unfreeze(&who);
    assert!(share.authorized(&who));
}

#[test]
fn nobody_can_act_on_another_account() {
    let w = world();
    let c = TestFundClient::new(&w.env, &w.fund);
    let victim = Address::generate(&w.env);
    let other = Address::generate(&w.env);
    c.onboard(&victim);
    let sign = |name: &'static str, target: &Address| {
        w.env.mock_auths(&[MockAuth {
            address: &other,
            invoke: &MockAuthInvoke {
                contract: &w.fund,
                fn_name: name,
                args: (target.clone(),).into_val(&w.env),
                sub_invokes: &[],
            },
        }]);
    };
    sign("freeze", &victim);
    assert!(c.try_freeze(&victim).is_err());
    let stranger = Address::generate(&w.env);
    sign("onboard", &stranger);
    assert!(c.try_onboard(&stranger).is_err());
    let share = StellarAssetClient::new(&w.env, &w.share);
    assert!(share.authorized(&victim) && !share.authorized(&stranger));
}

/// A contract address, such as the desk, can only be approved by that contract
/// calling in itself. With no signature it stays unauthorized.
#[test]
fn a_contract_cannot_be_approved_by_anyone_else() {
    let w = world();
    let c = TestFundClient::new(&w.env, &w.fund);
    let desk_like = w.env.register(TestFund, (w.share.clone(), GRANT));
    w.env.set_auths(&[]);
    assert!(c.try_onboard(&desk_like).is_err());
    assert!(!StellarAssetClient::new(&w.env, &w.share).authorized(&desk_like));
}
