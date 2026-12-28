//! A repo whose price, interest and bond are not on the chain.
//!
//! One contract is one repo between one seller and one lender. The shares move
//! wallet to wallet in public, as the issuer's allowlist requires. The cash moves
//! on a confidential token (`sealed_cash`), and this contract is itself an account
//! on that token. It never holds shares.
//!
//! The contract cannot read a hidden amount. It relies on two facts:
//!
//! - Both parties know the key of the repo's account, so either can prove a
//!   payout, but only this contract can authorize one. Each final state pays one
//!   party, and that party takes the whole balance.
//! - The commitment of a transfer is fixed by its amount and blinding. The parties
//!   agree the commitments of the buy back price and of its refund at opening, and
//!   the contract accepts those two payments only if they carry them.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, symbol_short,
    token::TokenClient, xdr::FromXdr, Address, Bytes, BytesN, Env, Executable, Map, Symbol,
};
use stellar_confidential::{ConfidentialTokenClient, TransferData, TransferPayload};

pub const MIN_TERM: u64 = 3_600;
pub const MAX_TERM: u64 = 30 * 86_400;
pub const MIN_GRACE: u64 = 3_600;
pub const MAX_GRACE: u64 = 3 * 86_400;
pub const MAX_OFFER_LIFE: u64 = 7 * 86_400;
/// How long after `deliver_by` the seller has to claim before the repo can unwind.
pub const CLAIM_SECS: u64 = 7 * 86_400;

const DAY: u32 = 17_280;
const TTL_LOW: u32 = 45 * DAY;
const TTL_HIGH: u32 = 120 * DAY;
const REPO: Symbol = symbol_short!("repo");

/// Names in `Repo::notes`. Lender to repo, set by `fund`.
const BOND: Symbol = symbol_short!("bond");
/// Lender to seller, set by `open` with the two below.
const PRICE: Symbol = symbol_short!("price");
/// Seller to repo: the only payment that starts a return.
const REPAY: Symbol = symbol_short!("repay");
/// Repo to seller: the only payment that unwinds a return.
const REFUND: Symbol = symbol_short!("refund");

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    BadParty = 401,
    BadAsset = 402,
    InvalidUnits = 403,
    InvalidTerm = 404,
    InvalidGrace = 405,
    InvalidDelivery = 406,
    InvalidExpiry = 407,
    WrongStatus = 408,
    OfferExpired = 409,
    GraceExpired = 410,
    GraceNotOver = 411,
    DeliveryPending = 412,
    KeepOneUnit = 413,
    BadPayment = 414,
    WrongAmount = 415,
}

/// The public terms. The cash terms are only in the notes below, encrypted.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub lender: Address,
    pub seller: Address,
    pub shares: Address,
    pub units: i128,
    /// The confidential token that carries the cash.
    pub cash: Address,
    pub open_by: u64,
    pub term_secs: u64,
    pub grace_secs: u64,
    pub delivery_secs: u64,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Created = 0,
    Funded = 1,
    Open = 2,
    Returning = 3,
    Repurchased = 4,
    FailedDelivery = 5,
    Defaulted = 6,
    Unwound = 7,
    Cancelled = 8,
}

/// What the holder of the recipient's viewing key needs to open one transfer.
/// Kept in storage so that either party can rebuild the repo from its own key.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Note {
    pub commitment: BytesN<64>,
    pub r_e_point: BytesN<64>,
    pub sigma: BytesN<32>,
    pub v_tilde: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Repo {
    pub terms: Terms,
    pub status: Status,
    pub notes: Map<Symbol, Note>,
    pub matures_at: u64,
    pub grace_ends_at: u64,
    pub deliver_by: u64,
}

#[contractevent]
pub struct Funded {
    #[topic]
    pub lender: Address,
    #[topic]
    pub seller: Address,
    pub shares: Address,
    pub units: i128,
}

#[contractevent]
pub struct Opened {
    #[topic]
    pub lender: Address,
    #[topic]
    pub seller: Address,
    pub units: i128,
    pub matures_at: u64,
    pub grace_ends_at: u64,
}

#[contractevent]
pub struct ReturnRequested {
    #[topic]
    pub lender: Address,
    #[topic]
    pub seller: Address,
    pub deliver_by: u64,
}

/// The repo reached a final state. `paid` may now collect the balance.
#[contractevent]
pub struct Closed {
    #[topic]
    pub status: Status,
    #[topic]
    pub paid: Address,
}

#[contract]
pub struct SealedRepo;

#[contractimpl]
impl SealedRepo {
    pub fn __constructor(env: Env, terms: Terms) -> Result<(), Error> {
        let now = env.ledger().timestamp();
        let this = env.current_contract_address();
        if terms.seller == terms.lender || terms.seller == this || terms.lender == this {
            return Err(Error::BadParty);
        }
        // A Stellar Asset Contract lets a holder block its own receipt with a
        // trustline limit, so signed delivery is not safe there. Use the desk.
        if terms.shares == terms.cash
            || !matches!(terms.shares.executable(), Some(Executable::Wasm(_)))
        {
            return Err(Error::BadAsset);
        }
        if terms.units <= 0 {
            return Err(Error::InvalidUnits);
        }
        if !(MIN_TERM..=MAX_TERM).contains(&terms.term_secs) {
            return Err(Error::InvalidTerm);
        }
        if !(MIN_GRACE..=MAX_GRACE).contains(&terms.grace_secs) {
            return Err(Error::InvalidGrace);
        }
        if !(MIN_GRACE..=MAX_GRACE).contains(&terms.delivery_secs) {
            return Err(Error::InvalidDelivery);
        }
        if terms.open_by <= now || terms.open_by - now > MAX_OFFER_LIFE {
            return Err(Error::InvalidExpiry);
        }
        save(
            &env,
            &Repo {
                terms,
                status: Status::Created,
                notes: Map::new(&env),
                matures_at: 0,
                grace_ends_at: 0,
                deliver_by: 0,
            },
        );
        Ok(())
    }

    /// The lender registers the repo's own account on the cash token.
    pub fn register(env: Env, auditor_id: u32, data: Bytes) -> Result<(), Error> {
        let repo = load(&env, Status::Created)?;
        repo.terms.lender.require_auth();
        cash(&env, &repo).register(&env.current_contract_address(), &auditor_id, &data);
        Ok(())
    }

    /// The lender locks the bond.
    pub fn fund(env: Env, data: Bytes) -> Result<(), Error> {
        let mut repo = load(&env, Status::Created)?;
        repo.terms.lender.require_auth();
        repo.notes.set(BOND, note(payload(&env, &data)?));
        cash(&env, &repo).confidential_transfer(
            &repo.terms.lender,
            &env.current_contract_address(),
            &data,
        );
        repo.status = Status::Funded;
        save(&env, &repo);
        Funded {
            lender: repo.terms.lender,
            seller: repo.terms.seller,
            shares: repo.terms.shares,
            units: repo.terms.units,
        }
        .publish(&env);
        Ok(())
    }

    /// Both sign. The shares and the price change hands in this call, and the two
    /// later payments are fixed. The contract cannot tell a wrong amount from a right
    /// one here: before signing, the seller checks the bond, `data`, `repay` and
    /// `refund`, and the lender `repay` and `refund` (`web/src/lib/sealed/agree.ts`).
    pub fn open(env: Env, data: Bytes, repay: Note, refund: Note) -> Result<(), Error> {
        let mut repo = load(&env, Status::Funded)?;
        let terms = repo.terms.clone();
        terms.seller.require_auth();
        terms.lender.require_auth();
        // The cash token asks a contract for its signature before it pays it, so a
        // seller with code could block `unwind` and keep the bond locked.
        if !matches!(terms.seller.executable(), None | Some(Executable::Account)) {
            return Err(Error::BadParty);
        }
        let now = env.ledger().timestamp();
        if now > terms.open_by {
            return Err(Error::OfferExpired);
        }
        repo.notes.set(PRICE, note(payload(&env, &data)?));
        repo.notes.set(REPAY, repay);
        repo.notes.set(REFUND, refund);
        repo.status = Status::Open;
        repo.matures_at = now + terms.term_secs;
        repo.grace_ends_at = repo.matures_at + terms.grace_secs;
        save(&env, &repo);

        let shares = TokenClient::new(&env, &terms.shares);
        shares.transfer(&terms.seller, &terms.lender, &terms.units);
        // `claim_failed` moves one raw unit to prove the seller can receive.
        if shares.balance(&terms.seller) < 1 {
            return Err(Error::KeepOneUnit);
        }
        cash(&env, &repo).confidential_transfer(&terms.lender, &terms.seller, &data);
        Opened {
            lender: terms.lender,
            seller: terms.seller,
            units: terms.units,
            matures_at: repo.matures_at,
            grace_ends_at: repo.grace_ends_at,
        }
        .publish(&env);
        Ok(())
    }

    /// The seller pays the agreed buy back price into the repo. The lender then
    /// owes the shares, never before maturity.
    pub fn request_return(env: Env, data: Bytes) -> Result<(), Error> {
        let mut repo = load(&env, Status::Open)?;
        repo.terms.seller.require_auth();
        let now = env.ledger().timestamp();
        if now > repo.grace_ends_at {
            return Err(Error::GraceExpired);
        }
        let proved = must_carry(&env, &data, repo.notes.get(REPAY))?;
        repo.notes.set(REPAY, proved);
        repo.status = Status::Returning;
        repo.deliver_by = now.max(repo.matures_at) + repo.terms.delivery_secs;
        save(&env, &repo);

        let this = env.current_contract_address();
        let cash = cash(&env, &repo);
        cash.confidential_transfer(&repo.terms.seller, &this, &data);
        cash.merge(&this);
        ReturnRequested {
            lender: repo.terms.lender,
            seller: repo.terms.seller,
            deliver_by: repo.deliver_by,
        }
        .publish(&env);
        Ok(())
    }

    /// The lender signs the shares back, for as long as nobody claimed or unwound.
    pub fn deliver(env: Env) -> Result<(), Error> {
        let repo = load(&env, Status::Returning)?;
        let terms = repo.terms.clone();
        terms.lender.require_auth();
        close(&env, repo, Status::Repurchased);
        TokenClient::new(&env, &terms.shares).transfer(
            &terms.lender,
            &terms.seller,
            &terms.units,
        );
        Ok(())
    }

    /// The lender missed `deliver_by`. The seller shows it could have received the
    /// shares, then owns the whole balance: its own payment and the bond.
    pub fn claim_failed(env: Env) -> Result<(), Error> {
        let repo = load(&env, Status::Returning)?;
        let terms = repo.terms.clone();
        terms.seller.require_auth();
        if env.ledger().timestamp() <= repo.deliver_by {
            return Err(Error::DeliveryPending);
        }
        close(&env, repo, Status::FailedDelivery);
        TokenClient::new(&env, &terms.shares).transfer(&terms.seller, &terms.seller, &1);
        Ok(())
    }

    /// The seller did not buy back. Anyone may close: the lender keeps the shares
    /// and gets the bond.
    pub fn close_default(env: Env) -> Result<(), Error> {
        let repo = load(&env, Status::Open)?;
        if env.ledger().timestamp() <= repo.grace_ends_at {
            return Err(Error::GraceNotOver);
        }
        cash(&env, &repo).merge(&env.current_contract_address());
        close(&env, repo, Status::Defaulted);
        Ok(())
    }

    /// Nobody settled a return for a week, for example because the issuer removed
    /// the seller. The seller gets exactly its payment back, the lender the bond.
    /// Only a party can prove `data`, so the call needs no other signature.
    pub fn unwind(env: Env, data: Bytes) -> Result<(), Error> {
        let mut repo = load(&env, Status::Returning)?;
        if env.ledger().timestamp() <= repo.deliver_by + CLAIM_SECS {
            return Err(Error::DeliveryPending);
        }
        let proved = must_carry(&env, &data, repo.notes.get(REFUND))?;
        repo.notes.set(REFUND, proved);
        cash(&env, &repo).confidential_transfer(
            &env.current_contract_address(),
            &repo.terms.seller,
            &data,
        );
        close(&env, repo, Status::Unwound);
        Ok(())
    }

    /// The lender takes the bond back while the repo is not open.
    pub fn cancel(env: Env) -> Result<(), Error> {
        let repo = load(&env, Status::Funded)?;
        repo.terms.lender.require_auth();
        cash(&env, &repo).merge(&env.current_contract_address());
        close(&env, repo, Status::Cancelled);
        Ok(())
    }

    /// Pays the party that owns the balance in this final state.
    pub fn collect(env: Env, data: Bytes) -> Result<(), Error> {
        let repo = read(&env);
        let paid = owner(&repo).ok_or(Error::WrongStatus)?;
        paid.require_auth();
        cash(&env, &repo).confidential_transfer(&env.current_contract_address(), &paid, &data);
        Ok(())
    }

    pub fn repo(env: Env) -> Repo {
        read(&env)
    }
}

fn owner(repo: &Repo) -> Option<Address> {
    match repo.status {
        Status::FailedDelivery => Some(repo.terms.seller.clone()),
        Status::Repurchased | Status::Defaulted | Status::Unwound | Status::Cancelled => {
            Some(repo.terms.lender.clone())
        }
        Status::Created | Status::Funded | Status::Open | Status::Returning => None,
    }
}

fn close(env: &Env, mut repo: Repo, status: Status) {
    repo.status = status;
    save(env, &repo);
    if let Some(paid) = owner(&repo) {
        Closed { status, paid }.publish(env);
    }
}

fn cash<'a>(env: &'a Env, repo: &Repo) -> ConfidentialTokenClient<'a> {
    ConfidentialTokenClient::new(env, &repo.terms.cash)
}

fn payload(env: &Env, data: &Bytes) -> Result<TransferPayload, Error> {
    TransferData::from_xdr(env, data)
        .map(|d| d.payload)
        .map_err(|_| Error::BadPayment)
}

fn note(p: TransferPayload) -> Note {
    Note {
        commitment: p.c_transfer,
        r_e_point: p.r_e_point,
        sigma: p.sigma,
        v_tilde: p.v_tilde,
    }
}

/// The cash token proves that a payment carries the commitment in its payload.
/// Comparing that commitment is comparing the amount. Returns the note as proved,
/// so that what the repo stores always opens its balance.
fn must_carry(env: &Env, data: &Bytes, agreed: Option<Note>) -> Result<Note, Error> {
    let paid = note(payload(env, data)?);
    match agreed {
        Some(n) if n.commitment == paid.commitment => Ok(paid),
        _ => Err(Error::WrongAmount),
    }
}

fn read(env: &Env) -> Repo {
    env.storage().instance().extend_ttl(TTL_LOW, TTL_HIGH);
    env.storage().instance().get(&REPO).unwrap()
}

fn load(env: &Env, status: Status) -> Result<Repo, Error> {
    let repo = read(env);
    if repo.status == status {
        Ok(repo)
    } else {
        Err(Error::WrongStatus)
    }
}

fn save(env: &Env, repo: &Repo) {
    env.storage().instance().set(&REPO, repo);
    env.storage().instance().extend_ttl(TTL_LOW, TTL_HIGH);
}

#[cfg(test)]
mod test;
