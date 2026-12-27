//! Signed mode (request_return, deliver, claim_failed) on contract tokens.
//! `findings` state the safe property and are red while open. `sound` stay green.
use super::tokens::{hook, Token, TokenClient as Share};
use super::*;
use soroban_sdk::{
    testutils::{MockAuth, MockAuthInvoke},
    IntoVal,
};

const LOT: i128 = 1_000 * U;
const HOUR: u64 = 3_600;
const MAX: i128 = 1_010 * U;

struct Deal {
    w: World,
    share: Address,
    lender: Address,
    seller: Address,
    id: u64,
}

/// Price 1.00, 5%, 7 day term, 1 day grace, 2% bond, 1 hour to deliver. The seller
/// keeps one spare unit, which the desk asks for. Both parties are contract
/// addresses so `mock_auths` can sign for them one call at a time.
fn deal() -> Deal {
    let w = World::new();
    let h = w.env.register(hook::Hook, ());
    let share = w.env.register(Token, (h,));
    let (lender, seller) = (w.signer(10_000 * U, 0), w.signer(5_000 * U, 0));
    Share::new(&w.env, &share).mint(&seller, &(LOT + U));
    let terms = Terms {
        price: U,
        rate_bps: 500,
        term_secs: 7 * 86_400,
        grace_secs: 86_400,
        bond_bps: 200,
        min_units: U,
        units: LOT,
        expires_at: w.now() + 86_400,
    };
    let o = w.client().post_signed_offer(&lender, &share, &HOUR, &terms);
    let id = w.client().sell(&seller, &o, &LOT, &seller);
    Deal { w, share, lender, seller, id }
}

impl Deal {
    fn tok(&self) -> Share<'_> {
        Share::new(&self.w.env, &self.share)
    }
    /// Cash in hand plus credit, against the start.
    fn gain(&self, who: &Address, start: i128) -> i128 {
        self.w.cash_token().balance(who) + self.w.client().credit(who) - start
    }
    fn past_deadline(&self) {
        self.w.set_time(self.w.client().repo(&self.id).deliver_by + 1);
    }
}

mod findings {
    use super::*;

    /// S-01. The seller opens a 7 day repo and asks for the shares in the same
    /// second. One hour later the bond is theirs, six days before maturity.
    #[test]
    fn s01_lender_must_not_owe_delivery_before_maturity() {
        let d = deal();
        d.w.client().request_return(&d.id, &MAX);
        d.w.set_time(START + HOUR + 1);
        let r = d.w.client().try_claim_failed(&d.id);
        let gain = d.gain(&d.seller, 5_000 * U) - LOT;
        std::println!("claim {:?}, seller gain over the share value {}", r, gain);
        assert!(gain <= 0, "seller took {} one hour into a 7 day repo", gain);
    }

    /// S-02. An issuer pause covers the delivery window and then ends. Nobody has
    /// claimed, the lender is ready, and deliver is refused.
    #[test]
    fn s02_lender_must_be_able_to_deliver_after_a_pause_if_unclaimed() {
        let d = deal();
        d.w.set_time(START + 7 * 86_400);
        d.w.client().request_return(&d.id, &MAX);
        d.tok().pause(&true);
        assert!(d.w.client().try_deliver(&d.id).is_err());
        d.past_deadline();
        d.tok().pause(&false);
        let r = d.w.client().try_deliver(&d.id);
        assert!(r.is_ok(), "{:?}", r);
    }

    /// S-03. The token lets a holder block itself. The seller does so for the
    /// window, unblocks, and passes the proof in claim_failed.
    #[test]
    fn s03_seller_must_not_block_itself_and_take_the_bond() {
        let d = deal();
        d.w.set_time(START + 7 * 86_400);
        d.w.client().request_return(&d.id, &MAX);
        d.tok().block_me(&d.seller, &true);
        assert!(d.w.client().try_deliver(&d.id).is_err(), "delivery must be blocked");
        d.past_deadline();
        d.tok().block_me(&d.seller, &false);
        let r = d.w.client().try_claim_failed(&d.id);
        assert!(r.is_err(), "seller blocked itself and gained {}", d.gain(&d.seller, 5_000 * U) - LOT);
    }

    /// S-04. The token caps a holder's balance. The seller fills up to the cap. A
    /// transfer of one unit to itself still works, so the proof passes.
    #[test]
    fn s04_seller_at_a_holding_cap_must_not_take_the_bond() {
        let d = deal();
        d.w.set_time(START + 7 * 86_400);
        d.w.client().request_return(&d.id, &MAX);
        d.tok().set_cap(&(2 * LOT));
        d.tok().mint(&d.seller, &(2 * LOT - U));
        assert!(d.w.client().try_deliver(&d.id).is_err(), "delivery must be blocked");
        d.past_deadline();
        let r = d.w.client().try_claim_failed(&d.id);
        assert!(r.is_err(), "seller at the cap gained {}", d.gain(&d.seller, 5_000 * U) - LOT);
    }
}

mod sound {
    use super::*;

    /// The lender signs deliver but leaves the share transfer out of the signature.
    /// Everything reverts: no credit, no seller fault. Control: the full signature.
    #[test]
    fn lender_cannot_fake_a_seller_failure_with_a_partial_signature() {
        let d = deal();
        d.w.client().request_return(&d.id, &MAX);
        for full in [false, true] {
            let transfer = [MockAuthInvoke {
                contract: &d.share,
                fn_name: "transfer",
                args: (d.lender.clone(), d.seller.clone(), LOT).into_val(&d.w.env),
                sub_invokes: &[],
            }];
            let r = d
                .w
                .client()
                .mock_auths(&[MockAuth {
                    address: &d.lender,
                    invoke: &MockAuthInvoke {
                        contract: &d.w.desk,
                        fn_name: "deliver",
                        args: (d.id,).into_val(&d.w.env),
                        sub_invokes: if full { &transfer } else { &[] },
                    },
                }])
                .try_deliver(&d.id);
            assert_eq!(r.is_ok(), full, "{:?}", r);
            assert_eq!(d.w.client().credit(&d.lender) > 0, full);
        }
    }

    /// At deliver_by only the lender can act, one second later the seller can.
    #[test]
    fn delivery_deadline_has_no_gap() {
        for late in [0u64, 1] {
            let d = deal();
            d.w.client().request_return(&d.id, &MAX);
            d.w.set_time(d.w.client().repo(&d.id).deliver_by + late);
            assert_eq!(d.w.client().try_claim_failed(&d.id).is_ok(), late == 1);
            if late == 0 {
                d.w.client().deliver(&d.id);
            }
        }
    }

    /// Every way out of Returning pays out exactly what the desk holds, once.
    #[test]
    fn returning_cash_is_paid_once_on_every_path() {
        for path in ["deliver", "claim", "unwind"] {
            let d = deal();
            let c = d.w.client();
            c.request_return(&d.id, &(3_000 * U));
            let owed = c.repo(&d.id).owed;
            assert_eq!(d.w.desk_cash(), owed + 20 * U, "max_pay above owed goes back");
            assert!(c.try_request_return(&d.id, &MAX).is_err());
            assert!(c.try_repurchase(&d.id, &MAX).is_err());
            match path {
                "deliver" => c.deliver(&d.id),
                "claim" => {
                    d.past_deadline();
                    c.claim_failed(&d.id)
                }
                _ => {
                    d.past_deadline();
                    d.tok().block_me(&d.seller, &true);
                    assert!(c.try_claim_failed(&d.id).is_err());
                    assert!(c.try_close_default(&d.id).is_err(), "seller has time to claim");
                    d.w.set_time(d.w.now() + CLAIM_SECS);
                    c.close_default(&d.id)
                }
            }
            assert_eq!(d.w.desk_cash(), c.credit(&d.lender) + c.credit(&d.seller));
            assert!(c.try_deliver(&d.id).is_err());
            assert!(c.try_claim_failed(&d.id).is_err());
            assert!(c.try_close_default(&d.id).is_err());
            std::println!(
                "{}: seller cash {} units {}; lender cash {} units {}",
                path, d.gain(&d.seller, 5_000 * U), d.tok().balance(&d.seller) - U,
                d.gain(&d.lender, 10_000 * U), d.tok().balance(&d.lender)
            );
        }
    }

    /// Control for the test below: with every signature granted the same hostile
    /// token does move the desk's cash, so authorization is what stops it.
    #[test]
    fn hostile_token_control_the_attack_itself_works() {
        let d = deal();
        d.w.client().request_return(&d.id, &MAX);
        d.tok().arm(&2, &d.w.desk, &d.w.cash, &d.seller, &LOT, &d.share);
        d.w.env.mock_all_auths_allowing_non_root_auth();
        d.w.client().deliver(&d.id);
        assert_eq!(d.tok().hits(), 1);
    }

    /// The share token turns hostile inside deliver and claim_failed: re-enter the
    /// desk, spend its cash, get it approved on the test fund's share.
    #[test]
    fn hostile_token_cannot_reenter_or_spend_desk_cash() {
        for mode in [1u32, 2, 4] {
            for claim in [false, true] {
                let d = deal();
                let honest = d.w.holder(10_000 * U, 0);
                d.w.post(&honest, U, 5 * LOT);
                let fund = d.w.env.register(super::super::fund::TestFund, (d.w.share.clone(), LOT));
                d.w.share_admin().set_admin(&fund);
                let c = d.w.client();
                c.request_return(&d.id, &MAX);
                d.tok().arm(&mode, &d.w.desk, &d.w.cash, &d.seller, &LOT, &fund);
                let before = d.w.desk_cash();
                let (who, name, from, amount) = if claim {
                    d.past_deadline();
                    (&d.seller, "claim_failed", d.seller.clone(), 1i128)
                } else {
                    (&d.lender, "deliver", d.lender.clone(), LOT)
                };
                // Real authorization: only this call and its share transfer are signed.
                let sub = [MockAuthInvoke {
                    contract: &d.share,
                    fn_name: "transfer",
                    args: (from, d.seller.clone(), amount).into_val(&d.w.env),
                    sub_invokes: &[],
                }];
                let auth = [MockAuth {
                    address: who,
                    invoke: &MockAuthInvoke {
                        contract: &d.w.desk,
                        fn_name: name,
                        args: (d.id,).into_val(&d.w.env),
                        sub_invokes: &sub,
                    },
                }];
                let c = c.mock_auths(&auth);
                if claim {
                    c.claim_failed(&d.id);
                } else {
                    c.deliver(&d.id);
                }
                assert_eq!(d.tok().hits(), 0, "mode {} got through", mode);
                let paid = if claim { c.repo(&d.id).owed + 20 * U } else { 0 };
                assert_eq!(d.w.desk_cash(), before - paid);
                assert!(!d.w.share_admin().authorized(&d.w.desk));
            }
        }
    }
}
