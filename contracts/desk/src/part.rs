//! Buy back part of a repo and roll the rest, in one transaction. Compiled only into
//! `desk_roll`: the desk deployed before this function existed keeps its exact code.
use crate::{
    add_credit, authorized, deliver, fill, lender_side, load_offer, load_repo, open_repo, owed_at,
    pay, save_repo, Delivery, Desk, DeskArgs, DeskClient, Error, Repo, RepoStatus,
};
use soroban_sdk::{contractevent, contractimpl, token::TokenClient, Address, Env};

/// The seller's net cash is `new_cash - owed`: received if positive, paid if negative.
#[contractevent]
pub struct PartRolled {
    #[topic]
    pub repo_id: u64,
    #[topic]
    pub seller: Address,
    #[topic]
    pub lender: Address,
    pub units_back: i128,
    pub units_rolled: i128,
    pub new_repo_id: u64,
    pub new_lender: Address,
    pub offer_id: u64,
    pub owed: i128,
    pub new_cash: i128,
}

#[contractimpl]
impl Desk {
    /// Ends an open repo: `units_back` return to the seller and the rest goes into
    /// `offer_id`, which may be the same lender's. The old lender is owed the whole
    /// repo, so nothing is split pro rata. The seller pays at most `max_pay` of
    /// shortfall, or receives the surplus.
    ///
    /// The seller signs. For Signed delivery the old lender signs the same call.
    pub fn roll_part(
        env: Env,
        repo_id: u64,
        offer_id: u64,
        units_back: i128,
        max_pay: i128,
    ) -> Result<u64, Error> {
        let mut repo = load_repo(&env, repo_id)?;
        if repo.status != RepoStatus::Open {
            return Err(Error::RepoNotOpen);
        }
        repo.seller.require_auth();
        if repo.delivery == Delivery::Signed {
            repo.lender.require_auth();
        }
        let now = env.ledger().timestamp();
        if now > repo.grace_ends_at {
            return Err(Error::GraceExpired);
        }
        if units_back < 0 || units_back >= repo.units {
            return Err(Error::InvalidUnits);
        }
        let units_rolled = repo.units - units_back;
        let mut offer = load_offer(&env, offer_id)?;
        // The kind of asset fixes the delivery, so equal assets mean equal delivery.
        if offer.asset != repo.asset {
            return Err(Error::AssetMismatch);
        }
        if offer.lender == repo.seller {
            return Err(Error::BadParty);
        }
        if repo.delivery == Delivery::Allowance && !authorized(&env, &repo.asset, &repo.seller) {
            return Err(Error::SellerCannotReceive);
        }
        if lender_side(&env, &repo).lender_fault {
            return Err(Error::LenderFault);
        }
        let owed = owed_at(&repo, now)?;
        let (cash, bond) = fill(&env, &mut offer, units_rolled)?;
        if max_pay < 0 || cash.checked_add(max_pay).ok_or(Error::Overflow)? < owed {
            return Err(Error::MaxPayExceeded);
        }

        hand_over(&env, &repo, &repo.seller, units_back)?;
        // Also when the lender stays the same: it shows the shares are free to move.
        hand_over(&env, &repo, &offer.lender, units_rolled)?;
        if max_pay > 0 {
            TokenClient::new(&env, &Self::cash(env.clone())).transfer(
                &repo.seller,
                &env.current_contract_address(),
                &max_pay,
            );
        }
        pay(&env, &repo.seller, cash + max_pay - owed);
        add_credit(&env, &repo.lender, owed + repo.bond);
        repo.status = RepoStatus::Rolled;
        save_repo(&env, &repo);

        let next = open_repo(&env, &offer, &repo.seller, units_rolled, cash, bond);
        if lender_side(&env, &next).lender_fault {
            return Err(Error::LenderFault);
        }
        // With nothing back, no transfer above shows that the seller can still receive.
        // The same one unit is what `claim_failed` moves later.
        if next.delivery == Delivery::Signed && units_back == 0 {
            let shares = TokenClient::new(&env, &next.asset);
            if shares.balance(&next.seller) < 1 {
                return Err(Error::KeepOneUnit);
            }
            shares.transfer(&next.seller, &next.seller, &1);
        }
        PartRolled {
            repo_id,
            seller: repo.seller,
            lender: repo.lender,
            units_back,
            units_rolled,
            new_repo_id: next.id,
            new_lender: offer.lender,
            offer_id,
            owed,
            new_cash: cash,
        }
        .publish(&env);
        Ok(next.id)
    }
}

/// Moves part of the repo's shares out of the lender: by the desk's allowance, or
/// under the lender's own signature.
fn hand_over(env: &Env, repo: &Repo, to: &Address, units: i128) -> Result<(), Error> {
    if units == 0 {
        return Ok(());
    }
    if repo.delivery == Delivery::Signed {
        TokenClient::new(env, &repo.asset).transfer(&repo.lender, to, &units);
        return Ok(());
    }
    let part = Repo { units, ..repo.clone() };
    if !deliver(env, &part, to) {
        return Err(Error::ShareTransferFailed);
    }
    Ok(())
}
