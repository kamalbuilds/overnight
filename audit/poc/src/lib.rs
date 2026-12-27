//! Overnight desk: title-transfer repo for permissioned shares.
//!
//! The contract holds only cash. It never holds the shares, not even inside a
//! transaction: they move holder to holder through `transfer` and `transfer_from`.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype,
    token::{StellarAssetClient, TokenClient},
    Address, Env, Vec,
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
        lender.require_auth();
        let cash = Self::cash(env.clone());
        let desk = env.current_contract_address();
        let now = env.ledger().timestamp();
        if asset == cash {
            return Err(Error::BadAsset);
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
        if !authorized(&env, &asset, &lender) {
            return Err(Error::LenderNotAuthorized);
        }
        let (cash_total, bond_total) = quote(units, price, bond_bps)?;
        let pull = cash_total.checked_add(bond_total).ok_or(Error::Overflow)?;
        TokenClient::new(&env, &cash).transfer(&lender, &desk, &pull);

        let share = TokenClient::new(&env, &asset);
        let allowance = share.allowance(&lender, &desk).saturating_add(units);
        let live_until = env.ledger().max_live_until_ledger() / ALLOWANCE_BUCKET * ALLOWANCE_BUCKET;
        share.approve(&lender, &desk, &allowance, &live_until);

        let id = next_id(&env, &Key::LastOffer);
        save_offer(
            &env,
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
        }
        .publish(&env);
        Ok(id)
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
        TokenClient::new(&env, &offer.asset).transfer(&seller, &offer.lender, &units);
        pay(&env, &pay_to, cash);
        let repo = open_repo(&env, &offer, &seller, units, cash, bond);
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
        let now = env.ledger().timestamp();
        if now > repo.grace_ends_at {
            return Err(Error::GraceExpired);
        }
        if !authorized(&env, &repo.asset, &repo.seller) {
            return Err(Error::SellerCannotReceive);
        }
        let owed = owed_at(&repo, now)?;
        let desk = env.current_contract_address();

        if !delivery(&env, &repo).lender_fault {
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

        repo.status = RepoStatus::FailedDelivery;
        save_repo(&env, &repo);
        // A seller who was paid through `pay_to` may have no cash trustline.
        let cash = TokenClient::new(&env, &Self::cash(env.clone()));
        if cash.try_transfer(&desk, &repo.seller, &repo.bond).is_err() {
            add_credit(&env, &repo.seller, repo.bond);
        }
        FailedDelivery {
            repo_id,
            seller: repo.seller,
            lender: repo.lender,
            units: repo.units,
            cash_kept: repo.cash,
            bond: repo.bond,
        }
        .publish(&env);
        Ok(RepoStatus::FailedDelivery)
    }

    /// Moves an open repo to a new lender's offer. The seller pays at most
    /// `max_pay` of shortfall, or receives the surplus.
    pub fn roll(env: Env, repo_id: u64, offer_id: u64, max_pay: i128) -> Result<u64, Error> {
        let mut repo = load_repo(&env, repo_id)?;
        if repo.status != RepoStatus::Open {
            return Err(Error::RepoNotOpen);
        }
        repo.seller.require_auth();
        let now = env.ledger().timestamp();
        if now > repo.grace_ends_at {
            return Err(Error::GraceExpired);
        }
        let mut offer = load_offer(&env, offer_id)?;
        if offer.asset != repo.asset {
            return Err(Error::AssetMismatch);
        }
        if offer.lender == repo.lender || offer.lender == repo.seller {
            return Err(Error::BadParty);
        }
        if !authorized(&env, &repo.asset, &repo.seller) {
            return Err(Error::SellerCannotReceive);
        }
        if delivery(&env, &repo).lender_fault {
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

    /// Anyone may close a repo once grace is over: the lender keeps the shares
    /// and takes the bond back.
    pub fn close_default(env: Env, repo_id: u64) -> Result<(), Error> {
        let mut repo = load_repo(&env, repo_id)?;
        if repo.status != RepoStatus::Open {
            return Err(Error::RepoNotOpen);
        }
        if env.ledger().timestamp() <= repo.grace_ends_at {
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
        if repo.status != RepoStatus::Open {
            return Err(Error::RepoNotOpen);
        }
        owed_at(&repo, env.ledger().timestamp())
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

/// The lender-fault reads. A read that fails counts against the lender. Running
/// out of budget or footprint is not catchable, so a caller cannot force that.
fn delivery(env: &Env, repo: &Repo) -> DeliveryStatus {
    let share = TokenClient::new(env, &repo.asset);
    let lender_authorized = authorized(env, &repo.asset, &repo.lender);
    let balance = share.try_balance(&repo.lender);
    let allowance = share.try_allowance(&repo.lender, &env.current_contract_address());
    let lender_balance = match balance {
        Ok(Ok(v)) => v,
        _ => 0,
    };
    let lender_allowance = match allowance {
        Ok(Ok(v)) => v,
        _ => 0,
    };
    DeliveryStatus {
        seller_can_receive: authorized(env, &repo.asset, &repo.seller),
        lender_authorized,
        lender_balance,
        lender_allowance,
        lender_fault: !lender_authorized
            || lender_balance < repo.units
            || lender_allowance < repo.units,
    }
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
    };
    save_repo(env, &repo);
    repo
}

/// Cash plus actual/360 interest for the time elapsed, rounded up.
fn owed_at(repo: &Repo, now: u64) -> Result<i128, Error> {
    let interest = repo
        .cash
        .checked_mul(repo.rate_bps as i128)
        .and_then(|v| v.checked_mul((now - repo.opened_at) as i128))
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

#[cfg(test)]
mod test;
