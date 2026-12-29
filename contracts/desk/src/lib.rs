//! Overnight desk: title-transfer repo for permissioned shares.
//!
//! The contract holds only cash. It never holds the shares, not even inside a
//! transaction: they move holder to holder. An offer returns them by allowance
//! (`transfer_from`, Stellar Asset Contract shares) or under the lender's own
//! signature (`Signed`, tokens with no allowance).
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype,
    token::{StellarAssetClient, TokenClient},
    Address, Env, Executable, Vec,
};

pub const UNIT: i128 = 10_000_000;
/// 10_000 bps * 360 days * 86_400 seconds (actual/360).
pub const YEAR: i128 = 10_000 * 360 * 86_400;

pub const MIN_TERM: u64 = 3_600;
pub const MAX_TERM: u64 = 30 * 86_400;
pub const MIN_GRACE: u64 = 3_600;
pub const MAX_GRACE: u64 = 3 * 86_400;
pub const MAX_OFFER_LIFE: u64 = 7 * 86_400;
pub const MAX_BOND_BPS: u32 = 5_000;
pub const MAX_RATE_BPS: u32 = 10_000;
pub const PAGE: u32 = 50;
/// Interest is charged for at least this long, or the whole term if shorter, so
/// selling and buying back at once is not a free way to use up an offer.
pub const MIN_CHARGE_SECS: u64 = 86_400;
/// How long after `deliver_by` the seller has to claim before anyone may unwind.
pub const CLAIM_SECS: u64 = 7 * 86_400;

const DAY: u32 = 17_280;
const TTL_LOW: u32 = 45 * DAY;
const TTL_HIGH: u32 = 120 * DAY;
/// The allowance expiry is rounded down to this many ledgers. The raw maximum
/// moves every ledger, so a lender's signed `approve` would never match it.
pub const ALLOWANCE_BUCKET: u32 = 7 * DAY;

// Codes start at 101 so they never collide with the token contract's 1..=13,
// which surface unchanged when a transfer fails inside a desk call.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    OfferNotFound = 101,
    RepoNotFound = 102,
    InvalidPrice = 103,
    InvalidRate = 104,
    InvalidTerm = 105,
    InvalidGrace = 106,
    InvalidExpiry = 107,
    InvalidBond = 108,
    InvalidUnits = 109,
    BadAsset = 110,
    LenderNotAuthorized = 111,
    BadParty = 112,
    BelowMinUnits = 113,
    InsufficientUnits = 114,
    OfferExpired = 115,
    TooSmall = 116,
    SellerCannotReceive = 117,
    ShareTransferFailed = 118,
    LenderFault = 119,
    RepoNotOpen = 120,
    GraceExpired = 121,
    GraceNotOver = 122,
    AssetMismatch = 123,
    MaxPayExceeded = 124,
    NothingToWithdraw = 125,
    Overflow = 126,
    OfferClosed = 127,
    InvalidDelivery = 128,
    WrongDelivery = 129,
    RepoNotReturning = 130,
    DeliveryPending = 132,
    RollUnsupported = 133,
    UseAllowance = 134,
    KeepOneUnit = 135,
    CashBlocked = 136,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Delivery {
    Allowance = 0,
    Signed = 1,
}

/// The terms of a Signed offer (`post_offer` takes the same as arguments).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub price: i128,
    pub rate_bps: u32,
    pub term_secs: u64,
    pub grace_secs: u64,
    pub bond_bps: u32,
    pub min_units: i128,
    pub units: i128,
    pub expires_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Offer {
    pub id: u64,
    pub lender: Address,
    pub asset: Address,
    pub price: i128,
    pub rate_bps: u32,
    pub term_secs: u64,
    pub grace_secs: u64,
    pub bond_bps: u32,
    pub min_units: i128,
    pub units_left: i128,
    pub expires_at: u64,
    pub cash_left: i128,
    pub bond_left: i128,
    pub delivery: Delivery,
    pub delivery_secs: u64,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum RepoStatus {
    Open = 0,
    Repurchased = 1,
    FailedDelivery = 2,
    Defaulted = 3,
    Rolled = 4,
    Returning = 5,
    Unwound = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Repo {
    pub id: u64,
    pub seller: Address,
    pub lender: Address,
    pub asset: Address,
    pub units: i128,
    pub cash: i128,
    pub rate_bps: u32,
    pub opened_at: u64,
    pub matures_at: u64,
    pub grace_ends_at: u64,
    pub bond: i128,
    pub status: RepoStatus,
    pub delivery: Delivery,
    pub delivery_secs: u64,
    pub owed: i128,
    pub deliver_by: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeliveryStatus {
    pub seller_can_receive: bool,
    pub lender_authorized: bool,
    pub lender_balance: i128,
    pub lender_allowance: i128,
    pub lender_fault: bool,
}

#[contracttype]
pub enum Key {
    Cash,
    LastOffer,
    LastRepo,
    Offer(u64),
    Repo(u64),
    Credit(Address),
}

#[contractevent]
pub struct OfferPosted {
    #[topic]
    pub offer_id: u64,
    #[topic]
    pub lender: Address,
    #[topic]
    pub asset: Address,
    pub price: i128,
    pub rate_bps: u32,
    pub term_secs: u64,
    pub grace_secs: u64,
    pub bond_bps: u32,
    pub min_units: i128,
    pub units: i128,
    pub expires_at: u64,
    pub delivery: Delivery,
    pub delivery_secs: u64,
}

#[contractevent]
pub struct OfferCancelled {
    #[topic]
    pub offer_id: u64,
    #[topic]
    pub lender: Address,
    pub units: i128,
    pub refund: i128,
}

#[contractevent]
pub struct Sold {
    #[topic]
    pub repo_id: u64,
    #[topic]
    pub seller: Address,
    #[topic]
    pub lender: Address,
    pub offer_id: u64,
    pub asset: Address,
    pub units: i128,
    pub cash: i128,
    pub bond: i128,
    pub pay_to: Address,
    pub matures_at: u64,
    pub grace_ends_at: u64,
}

#[contractevent]
pub struct Repurchased {
    #[topic]
    pub repo_id: u64,
    #[topic]
    pub seller: Address,
    #[topic]
    pub lender: Address,
    pub units: i128,
    pub paid: i128,
    pub interest: i128,
    pub bond: i128,
}

#[contractevent]
pub struct FailedDelivery {
    #[topic]
    pub repo_id: u64,
    #[topic]
    pub seller: Address,
    #[topic]
    pub lender: Address,
    pub units: i128,
    pub cash_kept: i128,
    pub bond: i128,
    pub refund: i128,
}

#[contractevent]
pub struct ReturnRequested {
    #[topic]
    pub repo_id: u64,
    #[topic]
    pub seller: Address,
    #[topic]
    pub lender: Address,
    pub units: i128,
    pub owed: i128,
    pub deliver_by: u64,
}

#[contractevent]
pub struct Unwound {
    #[topic]
    pub repo_id: u64,
    #[topic]
    pub seller: Address,
    #[topic]
    pub lender: Address,
    pub units: i128,
    pub refund: i128,
    pub bond: i128,
}

#[contractevent]
pub struct Rolled {
    #[topic]
    pub repo_id: u64,
    #[topic]
    pub seller: Address,
    #[topic]
    pub lender: Address,
    pub new_repo_id: u64,
    pub new_lender: Address,
    pub offer_id: u64,
    pub owed: i128,
    pub new_cash: i128,
}

#[contractevent]
pub struct Defaulted {
    #[topic]
    pub repo_id: u64,
    #[topic]
    pub seller: Address,
    #[topic]
    pub lender: Address,
    pub units: i128,
    pub bond: i128,
}

#[contractevent]
pub struct Withdrawn {
    #[topic]
    pub who: Address,
    pub amount: i128,
}

#[contract]
pub struct Desk;

#[contractimpl]
impl Desk {
    pub fn __constructor(env: Env, cash: Address) {
        env.storage().instance().set(&Key::Cash, &cash);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn post_offer(
        env: Env,
        lender: Address,
        asset: Address,
        price: i128,
        rate_bps: u32,
        term_secs: u64,
        grace_secs: u64,
        bond_bps: u32,
        min_units: i128,
        units: i128,
        expires_at: u64,
    ) -> Result<u64, Error> {
        let terms = Terms {
            price,
            rate_bps,
            term_secs,
            grace_secs,
            bond_bps,
            min_units,
            units,
            expires_at,
        };
        post(&env, lender, asset, terms, Delivery::Allowance, 0)
    }

    /// An offer on shares that have no allowance: the lender returns them by
    /// signing `deliver` within `delivery_secs` of the seller's request.
    pub fn post_signed_offer(
        env: Env,
        lender: Address,
        asset: Address,
        delivery_secs: u64,
        terms: Terms,
    ) -> Result<u64, Error> {
        post(&env, lender, asset, terms, Delivery::Signed, delivery_secs)
    }

    pub fn cancel_offer(env: Env, offer_id: u64) -> Result<(), Error> {
        let mut offer = load_offer(&env, offer_id)?;
        offer.lender.require_auth();
        if offer.units_left == 0 {
            return Err(Error::OfferClosed);
        }
        let units = offer.units_left;
        let refund = offer.cash_left + offer.bond_left;
        offer.units_left = 0;
        offer.cash_left = 0;
        offer.bond_left = 0;
        save_offer(&env, &offer);
        pay(&env, &offer.lender, refund);
        if offer.delivery == Delivery::Allowance {
            release_allowance(&env, &offer, units);
        }
        OfferCancelled {
            offer_id,
            lender: offer.lender,
            units,
            refund,
        }
        .publish(&env);
        Ok(())
    }

    pub fn sell(
        env: Env,
        seller: Address,
        offer_id: u64,
        units: i128,
        pay_to: Address,
    ) -> Result<u64, Error> {
        seller.require_auth();
        let mut offer = load_offer(&env, offer_id)?;
        if seller == offer.lender || pay_to == env.current_contract_address() {
            return Err(Error::BadParty);
        }
        let (cash, bond) = fill(&env, &mut offer, units)?;
        let share = TokenClient::new(&env, &offer.asset);
        share.transfer(&seller, &offer.lender, &units);
        pay(&env, &pay_to, cash);
        let repo = open_repo(&env, &offer, &seller, units, cash, bond);
        match repo.delivery {
            // A lender who revoked or spent the allowance would hand the seller
            // the bond at once.
            Delivery::Allowance => {
                if lender_side(&env, &repo).lender_fault {
                    return Err(Error::LenderFault);
                }
            }
            // `claim_failed` moves one raw unit to prove the seller can receive.
            Delivery::Signed => {
                if share.balance(&seller) < 1 {
                    return Err(Error::KeepOneUnit);
                }
            }
        }
        Sold {
            repo_id: repo.id,
            seller,
            lender: offer.lender,
            offer_id,
            asset: offer.asset,
            units,
            cash,
            bond,
            pay_to,
            matures_at: repo.matures_at,
            grace_ends_at: repo.grace_ends_at,
        }
        .publish(&env);
        Ok(repo.id)
    }

    /// Ends a repo. The seller signs a transfer of `max_pay` and gets back what
    /// is not owed, or keeps it all and takes the bond if the lender cannot deliver.
    pub fn repurchase(env: Env, repo_id: u64, max_pay: i128) -> Result<RepoStatus, Error> {
        let mut repo = load_repo(&env, repo_id)?;
        if repo.status != RepoStatus::Open {
            return Err(Error::RepoNotOpen);
        }
        repo.seller.require_auth();
        if repo.delivery != Delivery::Allowance {
            return Err(Error::WrongDelivery);
        }
        let now = env.ledger().timestamp();
        if now > repo.grace_ends_at {
            return Err(Error::GraceExpired);
        }
        let status = delivery(&env, &repo);
        // A seller who cannot receive never costs the lender the bond, unless the
        // lender no longer holds or has released the units anyway.
        let lender_gone =
            status.lender_balance < repo.units || status.lender_allowance < repo.units;
        if !status.seller_can_receive && !lender_gone {
            return Err(Error::SellerCannotReceive);
        }
        let owed = owed_at(&repo, now)?;
        let desk = env.current_contract_address();

        if !status.lender_fault {
            if max_pay < owed {
                return Err(Error::MaxPayExceeded);
            }
            if deliver(&env, &repo, &repo.seller) {
                TokenClient::new(&env, &Self::cash(env.clone()))
                    .transfer(&repo.seller, &desk, &max_pay);
                pay(&env, &repo.seller, max_pay - owed);
                add_credit(&env, &repo.lender, owed + repo.bond);
                repo.status = RepoStatus::Repurchased;
                save_repo(&env, &repo);
                Repurchased {
                    repo_id,
                    seller: repo.seller,
                    lender: repo.lender,
                    units: repo.units,
                    paid: owed,
                    interest: owed - repo.cash,
                    bond: repo.bond,
                }
                .publish(&env);
                return Ok(RepoStatus::Repurchased);
            }
            // Delivery to the seller failed. If the lender can still move these
            // units (to themself), the fault is on the seller side: revert, which
            // also undoes this probe. Balance alone misses shares locked by the
            // lender's classic DEX offers.
            if deliver(&env, &repo, &repo.lender) {
                return Err(Error::ShareTransferFailed);
            }
        }

        fail_delivery(&env, &mut repo, 0);
        Ok(RepoStatus::FailedDelivery)
    }

    /// Signed delivery, step 1: the seller pays what is owed into the desk and
    /// interest stops. The lender then has `delivery_secs` to hand the shares back.
    pub fn request_return(env: Env, repo_id: u64, max_pay: i128) -> Result<(), Error> {
        let mut repo = load_repo(&env, repo_id)?;
        if repo.status != RepoStatus::Open {
            return Err(Error::RepoNotOpen);
        }
        repo.seller.require_auth();
        if repo.delivery != Delivery::Signed {
            return Err(Error::WrongDelivery);
        }
        let now = env.ledger().timestamp();
        if now > repo.grace_ends_at {
            return Err(Error::GraceExpired);
        }
        let owed = owed_at(&repo, now)?;
        if max_pay < owed {
            return Err(Error::MaxPayExceeded);
        }
        TokenClient::new(&env, &Self::cash(env.clone())).transfer(
            &repo.seller,
            &env.current_contract_address(),
            &max_pay,
        );
        pay(&env, &repo.seller, max_pay - owed);
        repo.status = RepoStatus::Returning;
        repo.owed = owed;
        // Never before maturity: an early request must not shorten the lender's
        // time to a few hours and hand the seller the bond.
        repo.deliver_by = now.max(repo.matures_at) + repo.delivery_secs;
        save_repo(&env, &repo);
        ReturnRequested {
            repo_id,
            seller: repo.seller,
            lender: repo.lender,
            units: repo.units,
            owed,
            deliver_by: repo.deliver_by,
        }
        .publish(&env);
        Ok(())
    }

    /// Signed delivery, step 2: the lender signs the shares back to the seller,
    /// for as long as nobody has claimed or unwound the repo (an issuer pause may
    /// outlast `deliver_by`). Any failure reverts. The contract sees the same error for a missing
    /// signature and for a token's own refusal, so it must not guess who is at
    /// fault here.
    pub fn deliver(env: Env, repo_id: u64) -> Result<(), Error> {
        let mut repo = load_repo(&env, repo_id)?;
        if repo.status != RepoStatus::Returning {
            return Err(Error::RepoNotReturning);
        }
        repo.lender.require_auth();
        TokenClient::new(&env, &repo.asset).transfer(&repo.lender, &repo.seller, &repo.units);
        add_credit(&env, &repo.lender, repo.owed + repo.bond);
        repo.status = RepoStatus::Repurchased;
        save_repo(&env, &repo);
        Repurchased {
            repo_id,
            seller: repo.seller,
            lender: repo.lender,
            units: repo.units,
            paid: repo.owed,
            interest: repo.owed - repo.cash,
            bond: repo.bond,
        }
        .publish(&env);
        Ok(())
    }

    /// The lender missed `deliver_by`. The seller takes back what it paid plus
    /// the bond, after showing it could have received the shares by moving one
    /// raw unit to itself under its own signature.
    pub fn claim_failed(env: Env, repo_id: u64) -> Result<(), Error> {
        let mut repo = load_repo(&env, repo_id)?;
        if repo.status != RepoStatus::Returning {
            return Err(Error::RepoNotReturning);
        }
        repo.seller.require_auth();
        if env.ledger().timestamp() <= repo.deliver_by {
            return Err(Error::DeliveryPending);
        }
        TokenClient::new(&env, &repo.asset).transfer(&repo.seller, &repo.seller, &1);
        let owed = repo.owed;
        fail_delivery(&env, &mut repo, owed);
        Ok(())
    }

    /// Moves an open repo to a new lender's offer. The seller pays at most
    /// `max_pay` of shortfall, or receives the surplus.
    pub fn roll(env: Env, repo_id: u64, offer_id: u64, max_pay: i128) -> Result<u64, Error> {
        let mut repo = load_repo(&env, repo_id)?;
        if repo.status != RepoStatus::Open {
            return Err(Error::RepoNotOpen);
        }
        repo.seller.require_auth();
        if repo.delivery != Delivery::Allowance {
            return Err(Error::RollUnsupported);
        }
        let now = env.ledger().timestamp();
        if now > repo.grace_ends_at {
            return Err(Error::GraceExpired);
        }
        let mut offer = load_offer(&env, offer_id)?;
        if offer.delivery != Delivery::Allowance {
            return Err(Error::WrongDelivery);
        }
        if offer.asset != repo.asset {
            return Err(Error::AssetMismatch);
        }
        if offer.lender == repo.lender || offer.lender == repo.seller {
            return Err(Error::BadParty);
        }
        if !authorized(&env, &repo.asset, &repo.seller) {
            return Err(Error::SellerCannotReceive);
        }
        if lender_side(&env, &repo).lender_fault {
            return Err(Error::LenderFault);
        }
        let (cash, bond) = fill(&env, &mut offer, repo.units)?;
        if !deliver(&env, &repo, &offer.lender) {
            return Err(Error::ShareTransferFailed);
        }

        let owed = owed_at(&repo, now)?;
        if max_pay < 0 || cash.checked_add(max_pay).ok_or(Error::Overflow)? < owed {
            return Err(Error::MaxPayExceeded);
        }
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
        let next = open_repo(&env, &offer, &repo.seller, repo.units, cash, bond);
        if lender_side(&env, &next).lender_fault {
            return Err(Error::LenderFault);
        }
        Rolled {
            repo_id,
            seller: repo.seller,
            lender: repo.lender,
            new_repo_id: next.id,
            new_lender: offer.lender,
            offer_id,
            owed,
            new_cash: cash,
        }
        .publish(&env);
        Ok(next.id)
    }

    /// Anyone may close a stale repo. Open and past grace: the lender keeps the
    /// shares and takes the bond back. Returning and never settled: the seller
    /// gets its payment back and the lender its bond, so nobody gains by waiting.
    pub fn close_default(env: Env, repo_id: u64) -> Result<(), Error> {
        let mut repo = load_repo(&env, repo_id)?;
        // While the cash issuer blocks the desk no seller can pay, so nobody is
        // closed as a default for it.
        if !authorized(&env, &Self::cash(env.clone()), &env.current_contract_address()) {
            return Err(Error::CashBlocked);
        }
        let now = env.ledger().timestamp();
        match repo.status {
            RepoStatus::Open => {
                if now <= repo.grace_ends_at {
                    return Err(Error::GraceNotOver);
                }
                repo.status = RepoStatus::Defaulted;
                save_repo(&env, &repo);
                add_credit(&env, &repo.lender, repo.bond);
                Defaulted {
                    repo_id,
                    seller: repo.seller,
                    lender: repo.lender,
                    units: repo.units,
                    bond: repo.bond,
                }
                .publish(&env);
            }
            RepoStatus::Returning => {
                if now <= repo.deliver_by + CLAIM_SECS {
                    return Err(Error::DeliveryPending);
                }
                repo.status = RepoStatus::Unwound;
                save_repo(&env, &repo);
                add_credit(&env, &repo.seller, repo.owed);
                add_credit(&env, &repo.lender, repo.bond);
                Unwound {
                    repo_id,
                    seller: repo.seller,
                    lender: repo.lender,
                    units: repo.units,
                    refund: repo.owed,
                    bond: repo.bond,
                }
                .publish(&env);
            }
            _ => return Err(Error::RepoNotOpen),
        }
        Ok(())
    }

    pub fn withdraw(env: Env, who: Address) -> Result<i128, Error> {
        who.require_auth();
        let amount = Self::credit(env.clone(), who.clone());
        if amount == 0 {
            return Err(Error::NothingToWithdraw);
        }
        env.storage().persistent().remove(&Key::Credit(who.clone()));
        env.storage().instance().extend_ttl(TTL_LOW, TTL_HIGH);
        pay(&env, &who, amount);
        Withdrawn { who, amount }.publish(&env);
        Ok(amount)
    }

    pub fn cash(env: Env) -> Address {
        env.storage().instance().get(&Key::Cash).unwrap()
    }

    pub fn offer(env: Env, offer_id: u64) -> Result<Offer, Error> {
        load_offer(&env, offer_id)
    }

    pub fn repo(env: Env, repo_id: u64) -> Result<Repo, Error> {
        load_repo(&env, repo_id)
    }

    pub fn owed(env: Env, repo_id: u64) -> Result<i128, Error> {
        let repo = load_repo(&env, repo_id)?;
        match repo.status {
            RepoStatus::Open => owed_at(&repo, env.ledger().timestamp()),
            RepoStatus::Returning => Ok(repo.owed),
            _ => Err(Error::RepoNotOpen),
        }
    }

    pub fn credit(env: Env, who: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&Key::Credit(who))
            .unwrap_or(0)
    }

    pub fn offers(env: Env, start: u64, limit: u32) -> Vec<Offer> {
        page(&env, &Key::LastOffer, start, limit, Key::Offer)
    }

    /// Id of the newest offer, 0 when there is none. Offers are numbered from 1 without gaps.
    pub fn offer_count(env: Env) -> u64 {
        env.storage().instance().get(&Key::LastOffer).unwrap_or(0)
    }

    /// Id of the newest repo, 0 when there is none. Repos are numbered from 1 without gaps.
    pub fn repo_count(env: Env) -> u64 {
        env.storage().instance().get(&Key::LastRepo).unwrap_or(0)
    }

    pub fn repos(env: Env, start: u64, limit: u32) -> Vec<Repo> {
        page(&env, &Key::LastRepo, start, limit, Key::Repo)
    }

    pub fn delivery_status(env: Env, repo_id: u64) -> Result<DeliveryStatus, Error> {
        Ok(delivery(&env, &load_repo(&env, repo_id)?))
    }
}

fn authorized(env: &Env, asset: &Address, who: &Address) -> bool {
    matches!(
        StellarAssetClient::new(env, asset).try_authorized(who),
        Ok(Ok(true))
    )
}

fn post(
    env: &Env,
    lender: Address,
    asset: Address,
    terms: Terms,
    mode: Delivery,
    delivery_secs: u64,
) -> Result<u64, Error> {
    lender.require_auth();
    let Terms {
        price,
        rate_bps,
        term_secs,
        grace_secs,
        bond_bps,
        min_units,
        units,
        expires_at,
    } = terms;
    let cash = Desk::cash(env.clone());
    let desk = env.current_contract_address();
    let now = env.ledger().timestamp();
    if asset == cash {
        return Err(Error::BadAsset);
    }
    // Lender-fault detection relies on the Stellar Asset Contract: it makes no
    // nested calls a caller could starve. Signed mode is for everything else.
    match (mode, asset.executable()) {
        (Delivery::Allowance, Some(Executable::StellarAsset)) => {}
        (Delivery::Signed, Some(Executable::Wasm(_))) => {}
        (Delivery::Signed, Some(Executable::StellarAsset)) => return Err(Error::UseAllowance),
        _ => return Err(Error::BadAsset),
    }
    if price <= 0 {
        return Err(Error::InvalidPrice);
    }
    if rate_bps > MAX_RATE_BPS {
        return Err(Error::InvalidRate);
    }
    if !(MIN_TERM..=MAX_TERM).contains(&term_secs) {
        return Err(Error::InvalidTerm);
    }
    if !(MIN_GRACE..=MAX_GRACE).contains(&grace_secs) {
        return Err(Error::InvalidGrace);
    }
    if bond_bps == 0 || bond_bps > MAX_BOND_BPS {
        return Err(Error::InvalidBond);
    }
    if min_units <= 0 || min_units > units {
        return Err(Error::InvalidUnits);
    }
    if expires_at <= now || expires_at - now > MAX_OFFER_LIFE {
        return Err(Error::InvalidExpiry);
    }
    if mode == Delivery::Signed && !(MIN_GRACE..=MAX_GRACE).contains(&delivery_secs) {
        return Err(Error::InvalidDelivery);
    }
    if mode == Delivery::Allowance && !authorized(env, &asset, &lender) {
        return Err(Error::LenderNotAuthorized);
    }
    let (cash_total, bond_total) = quote(units, price, bond_bps)?;
    let pull = cash_total.checked_add(bond_total).ok_or(Error::Overflow)?;
    TokenClient::new(env, &cash).transfer(&lender, &desk, &pull);

    if mode == Delivery::Allowance {
        let share = TokenClient::new(env, &asset);
        let allowance = share.allowance(&lender, &desk).saturating_add(units);
        share.approve(&lender, &desk, &allowance, &allowance_until(env));
    }

    let id = next_id(env, &Key::LastOffer);
    save_offer(
        env,
        &Offer {
            id,
            lender: lender.clone(),
            asset: asset.clone(),
            price,
            rate_bps,
            term_secs,
            grace_secs,
            bond_bps,
            min_units,
            units_left: units,
            expires_at,
            cash_left: cash_total,
            bond_left: bond_total,
            delivery: mode,
            delivery_secs,
        },
    );
    OfferPosted {
        offer_id: id,
        lender,
        asset,
        price,
        rate_bps,
        term_secs,
        grace_secs,
        bond_bps,
        min_units,
        units,
        expires_at,
        delivery: mode,
        delivery_secs,
    }
    .publish(env);
    Ok(id)
}

/// The lender did not deliver: the seller keeps the cash and takes the bond,
/// plus `refund` if it had already paid into the desk.
fn fail_delivery(env: &Env, repo: &mut Repo, refund: i128) {
    repo.status = RepoStatus::FailedDelivery;
    save_repo(env, repo);
    // A seller who was paid through `pay_to` may have no cash trustline.
    let total = refund + repo.bond;
    let cash = TokenClient::new(env, &Desk::cash(env.clone()));
    if cash
        .try_transfer(&env.current_contract_address(), &repo.seller, &total)
        .is_err()
    {
        add_credit(env, &repo.seller, total);
    }
    FailedDelivery {
        repo_id: repo.id,
        seller: repo.seller.clone(),
        lender: repo.lender.clone(),
        units: repo.units,
        cash_kept: repo.cash,
        bond: repo.bond,
        refund,
    }
    .publish(env);
}

/// The lender-side reads. A read that fails counts against the lender. Running
/// out of budget or footprint is not catchable, so a caller cannot force that.
/// The seller side is not read here: `seller_can_receive` is `true`.
fn lender_side(env: &Env, repo: &Repo) -> DeliveryStatus {
    let share = TokenClient::new(env, &repo.asset);
    let lender_balance = match share.try_balance(&repo.lender) {
        Ok(Ok(v)) => v,
        _ => 0,
    };
    // A token without allowances says nothing about who is approved; only the
    // balance can be read.
    if repo.delivery == Delivery::Signed {
        return DeliveryStatus {
            seller_can_receive: true,
            lender_authorized: true,
            lender_balance,
            lender_allowance: 0,
            lender_fault: lender_balance < repo.units,
        };
    }
    let lender_authorized = authorized(env, &repo.asset, &repo.lender);
    let lender_allowance = match share.try_allowance(&repo.lender, &env.current_contract_address())
    {
        Ok(Ok(v)) => v,
        _ => 0,
    };
    DeliveryStatus {
        seller_can_receive: true,
        lender_authorized,
        lender_balance,
        lender_allowance,
        lender_fault: !lender_authorized
            || lender_balance < repo.units
            || lender_allowance < repo.units,
    }
}

/// `lender_side` plus whether the seller can receive the shares back.
fn delivery(env: &Env, repo: &Repo) -> DeliveryStatus {
    let mut status = lender_side(env, repo);
    if repo.delivery == Delivery::Allowance {
        status.seller_can_receive = authorized(env, &repo.asset, &repo.seller);
    }
    status
}

fn allowance_until(env: &Env) -> u32 {
    env.ledger().max_live_until_ledger() / ALLOWANCE_BUCKET * ALLOWANCE_BUCKET
}

/// Takes back the allowance that `post` added for units no repo can need. Units
/// already in repos stay approved.
fn release_allowance(env: &Env, offer: &Offer, units: i128) {
    let share = TokenClient::new(env, &offer.asset);
    let desk = env.current_contract_address();
    let left = (share.allowance(&offer.lender, &desk) - units).max(0);
    share.approve(&offer.lender, &desk, &left, &allowance_until(env));
}

/// Moves the repo's units out of the lender with the desk's allowance. A failed
/// attempt leaves no trace.
fn deliver(env: &Env, repo: &Repo, to: &Address) -> bool {
    matches!(
        TokenClient::new(env, &repo.asset).try_transfer_from(
            &env.current_contract_address(),
            &repo.lender,
            to,
            &repo.units,
        ),
        Ok(Ok(()))
    )
}

fn quote(units: i128, price: i128, bond_bps: u32) -> Result<(i128, i128), Error> {
    let cash = units.checked_mul(price).ok_or(Error::Overflow)? / UNIT;
    let bond = cash.checked_mul(bond_bps as i128).ok_or(Error::Overflow)? / 10_000;
    if cash == 0 || bond == 0 {
        return Err(Error::TooSmall);
    }
    Ok((cash, bond))
}

/// Takes `units` out of an offer and returns the cash and bond they carry.
fn fill(env: &Env, offer: &mut Offer, units: i128) -> Result<(i128, i128), Error> {
    if offer.units_left == 0 {
        return Err(Error::OfferClosed);
    }
    if env.ledger().timestamp() >= offer.expires_at {
        return Err(Error::OfferExpired);
    }
    if units <= 0 {
        return Err(Error::InvalidUnits);
    }
    if units > offer.units_left {
        return Err(Error::InsufficientUnits);
    }
    if units < offer.min_units && units != offer.units_left {
        return Err(Error::BelowMinUnits);
    }
    let (cash, bond) = quote(units, offer.price, offer.bond_bps)?;
    offer.units_left -= units;
    offer.cash_left -= cash;
    offer.bond_left -= bond;
    if offer.units_left == 0 {
        let dust = offer.cash_left + offer.bond_left;
        if dust > 0 {
            add_credit(env, &offer.lender, dust);
        }
        offer.cash_left = 0;
        offer.bond_left = 0;
    }
    save_offer(env, offer);
    Ok((cash, bond))
}

fn open_repo(
    env: &Env,
    offer: &Offer,
    seller: &Address,
    units: i128,
    cash: i128,
    bond: i128,
) -> Repo {
    let opened_at = env.ledger().timestamp();
    let matures_at = opened_at + offer.term_secs;
    let repo = Repo {
        id: next_id(env, &Key::LastRepo),
        seller: seller.clone(),
        lender: offer.lender.clone(),
        asset: offer.asset.clone(),
        units,
        cash,
        rate_bps: offer.rate_bps,
        opened_at,
        matures_at,
        grace_ends_at: matures_at + offer.grace_secs,
        bond,
        status: RepoStatus::Open,
        delivery: offer.delivery,
        delivery_secs: offer.delivery_secs,
        owed: 0,
        deliver_by: 0,
    };
    save_repo(env, &repo);
    repo
}

/// Cash plus actual/360 interest for the time elapsed (at least
/// `MIN_CHARGE_SECS` or the term), rounded up.
fn owed_at(repo: &Repo, now: u64) -> Result<i128, Error> {
    let term = repo.matures_at - repo.opened_at;
    let billed = (now - repo.opened_at).max(term.min(MIN_CHARGE_SECS));
    let interest = repo
        .cash
        .checked_mul(repo.rate_bps as i128)
        .and_then(|v| v.checked_mul(billed as i128))
        .and_then(|v| v.checked_add(YEAR - 1))
        .ok_or(Error::Overflow)?
        / YEAR;
    repo.cash.checked_add(interest).ok_or(Error::Overflow)
}

/// Sends cash held by the desk. Zero is a no-op.
fn pay(env: &Env, to: &Address, amount: i128) {
    if amount > 0 {
        TokenClient::new(env, &Desk::cash(env.clone())).transfer(
            &env.current_contract_address(),
            to,
            &amount,
        );
    }
}

fn add_credit(env: &Env, who: &Address, amount: i128) {
    let key = Key::Credit(who.clone());
    let total = Desk::credit(env.clone(), who.clone()) + amount;
    env.storage().persistent().set(&key, &total);
    env.storage().persistent().extend_ttl(&key, TTL_LOW, TTL_HIGH);
}

fn next_id(env: &Env, key: &Key) -> u64 {
    let id: u64 = env.storage().instance().get(key).unwrap_or(0) + 1;
    env.storage().instance().set(key, &id);
    env.storage().instance().extend_ttl(TTL_LOW, TTL_HIGH);
    id
}

fn load_offer(env: &Env, id: u64) -> Result<Offer, Error> {
    env.storage()
        .persistent()
        .get(&Key::Offer(id))
        .ok_or(Error::OfferNotFound)
}

fn load_repo(env: &Env, id: u64) -> Result<Repo, Error> {
    env.storage()
        .persistent()
        .get(&Key::Repo(id))
        .ok_or(Error::RepoNotFound)
}

fn save_offer(env: &Env, offer: &Offer) {
    let key = Key::Offer(offer.id);
    env.storage().persistent().set(&key, offer);
    env.storage().persistent().extend_ttl(&key, TTL_LOW, TTL_HIGH);
}

fn save_repo(env: &Env, repo: &Repo) {
    let key = Key::Repo(repo.id);
    env.storage().persistent().set(&key, repo);
    env.storage().persistent().extend_ttl(&key, TTL_LOW, TTL_HIGH);
    env.storage().instance().extend_ttl(TTL_LOW, TTL_HIGH);
}

fn page<T>(env: &Env, last: &Key, start: u64, limit: u32, key: fn(u64) -> Key) -> Vec<T>
where
    T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>
        + soroban_sdk::IntoVal<Env, soroban_sdk::Val>,
{
    let last: u64 = env.storage().instance().get(last).unwrap_or(0);
    let mut out = Vec::new(env);
    let mut id = start.max(1);
    while id <= last && out.len() < limit.min(PAGE) {
        if let Some(item) = env.storage().persistent().get::<_, T>(&key(id)) {
            out.push_back(item);
        }
        id += 1;
    }
    out
}

#[cfg(feature = "part")]
mod part;
#[cfg(test)]
mod test;
