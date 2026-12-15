//! Ballast Governor: post-quantum, multi-party control of a Stellar asset.
//!
//! The governor becomes the admin of a Stellar Asset Contract (SAC). Operational actions (mint,
//! clawback, freeze, pause minting) need `operational_threshold` approvals; control changes (admin
//! handover, policy, signer set, unpause minting) need `control_threshold`. Each approval is an
//! ML-DSA-65 signature (FIPS 204, CAP-87) and, for hybrid signers, an Ed25519 co-signature over the
//! same digest. Mints are rate-limited and capped; control changes are timelocked and any signer
//! the change keeps can veto them before they execute.
//!
//! The contract has no upgrade path: the code that governs the asset is the code holders
//! can verify.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::StellarAssetClient, xdr::ToXdr, Address, Bytes, BytesN, Env, String, Vec,
};

#[cfg(test)]
mod test;

/// Domain-separation contexts passed to ML-DSA (FIPS 204 `ctx`). A proposer's signature can never
/// be replayed as an approval of the same digest, nor an approval as a proposal.
pub const CTX_PROPOSE: &[u8] = b"ballast:propose:v1";
pub const CTX_APPROVE: &[u8] = b"ballast:approve:v1";
pub const CTX_CANCEL: &[u8] = b"ballast:cancel:v1";

/// Bitmask of approvals limits the signer set to 32; keep it small for cost.
pub const MAX_SIGNERS: u32 = 10;
const MAX_MEMO: u32 = 256;
const MAX_MINTS_IN_WINDOW: u32 = 64;
/// Upper bound for every policy duration (one year), so time arithmetic never overflows.
const MAX_DURATION: u64 = 365 * 86_400;

/// Codes start at 101 so they never collide with the SAC's own error codes (2..15).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    BadThreshold = 101,
    TooManySigners = 102,
    DuplicateSigner = 103,
    UnknownSigner = 104,
    MissingEd25519 = 105,
    UnexpectedEd25519 = 106,
    NoSuchProposal = 107,
    NotPending = 108,
    AlreadyApproved = 109,
    Expired = 110,
    StaleSignerSet = 111,
    NotApproved = 112,
    Timelocked = 113,
    MintWindowExceeded = 114,
    SupplyCapExceeded = 115,
    BadAmount = 116,
    BadPolicy = 117,
    MemoTooLong = 118,
    CannotVetoOwnRemoval = 119,
    OnlyProposerCanCancel = 120,
    TooManyMintsInWindow = 121,
    EmptyBatch = 122,
    MintingPaused = 123,
    AdminIsGovernor = 124,
}

/// One approver. The ML-DSA-65 key is mandatory; an Ed25519 key makes the signer hybrid.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signer {
    pub ml_dsa_pk: BytesN<1952>,
    pub ed25519_pk: Option<BytesN<32>>,
}

/// One signer's approval of a digest.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Approval {
    pub ml_dsa_sig: BytesN<3309>,
    pub ed25519_sig: Option<BytesN<64>>,
}

/// One entry of `approve_batch`: the signer slot and its approval.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignerApproval {
    pub signer: u32,
    pub approval: Approval,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// Length of the mint rate-limit window, in seconds.
    pub mint_window_secs: u64,
    /// Most that may be minted within one window (stroops).
    pub mint_window_limit: i128,
    /// Ceiling on net supply issued through this governor (minted minus clawed back).
    pub supply_cap: i128,
    /// Delay between reaching the threshold and executing a control change.
    pub timelock_secs: u64,
    /// How long a proposal may collect approvals, and how long an approved one stays executable.
    pub proposal_ttl_secs: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Action {
    Mint(Address, i128),
    Clawback(Address, i128),
    /// `false` freezes the holder, `true` restores it.
    SetAuthorized(Address, bool),
    /// Hand the SAC admin to another address (timelocked).
    SetAdmin(Address),
    /// Replace the policy (timelocked).
    SetPolicy(Policy),
    /// Replace the signer set, operational threshold and control threshold (timelocked); invalidates pending proposals.
    SetSigners(Vec<Signer>, u32, u32),
    /// Stop every mint at once (operational threshold, runs on approval, no veto).
    PauseMinting,
    /// Allow mints again (control threshold, timelocked, vetoable).
    UnpauseMinting,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Pending,
    Approved,
    Executed,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proposal {
    pub action: Action,
    pub memo: String,
    pub epoch: u32,
    pub created_at: u64,
    /// Signer index that opened the proposal.
    pub proposer: u32,
    /// Approvals needed, fixed at creation from the operational or control threshold.
    pub threshold: u32,
    pub approvals: u32,
    pub approved_at: u64,
    /// Earliest execution time, fixed when the threshold is met (a later policy change cannot shorten it).
    pub execute_after: u64,
    /// Last moment to approve (while pending) or execute (once approved), fixed when set.
    pub expires_at: u64,
    pub status: Status,
}

/// The exact bytes every signer signs (after XDR encoding and SHA-256).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignedPayload {
    pub network: BytesN<32>,
    pub governor: Address,
    pub epoch: u32,
    pub proposal: u64,
    pub action: Action,
    pub memo: String,
}

/// Read-only view of the mint limits: what was minted in the last `mint_window_secs`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MintState {
    /// Time of the oldest mint still inside the rolling window (now if none).
    pub window_start: u64,
    pub minted_in_window: i128,
    pub net_issued: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MintEntry {
    pub at: u64,
    pub amount: i128,
}

/// Stored mint record: recent mints for the rolling window, and net issuance for the cap.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MintLog {
    pub recent: Vec<MintEntry>,
    pub net_issued: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub asset: Address,
    pub signers: Vec<Signer>,
    /// Approvals for Mint, Clawback, SetAuthorized and PauseMinting.
    pub operational_threshold: u32,
    /// Approvals for SetAdmin, SetPolicy, SetSigners and UnpauseMinting; never below the operational threshold.
    pub control_threshold: u32,
    pub policy: Policy,
    pub epoch: u32,
    pub next_id: u64,
    /// Set by PauseMinting, cleared by UnpauseMinting; while set every Mint fails.
    pub mint_paused: bool,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Mint,
    Proposal(u64),
}

#[contractevent(topics = ["proposed"])]
pub struct Proposed {
    #[topic]
    pub id: u64,
    pub signer: u32,
    pub action: Action,
    pub memo: String,
}

#[contractevent(topics = ["approved"])]
pub struct Approved {
    #[topic]
    pub id: u64,
    pub signer: u32,
    pub approvals: u32,
}

#[contractevent(topics = ["executed"])]
pub struct Executed {
    #[topic]
    pub id: u64,
    pub action: Action,
    pub memo: String,
}

#[contractevent(topics = ["cancelled"])]
pub struct Cancelled {
    #[topic]
    pub id: u64,
    pub signer: u32,
}

#[contract]
pub struct Governor;

#[contractimpl]
impl Governor {
    pub fn __constructor(env: Env, asset: Address, signers: Vec<Signer>, operational_threshold: u32, control_threshold: u32, policy: Policy) {
        check_signers(&env, &signers, operational_threshold, control_threshold);
        check_policy(&env, &policy);
        let cfg = Config { asset, signers, operational_threshold, control_threshold, policy, epoch: 0, next_id: 0, mint_paused: false };
        env.storage().instance().set(&Key::Config, &cfg);
        env.storage().instance().set(&Key::Mint, &MintLog { recent: Vec::new(&env), net_issued: 0 });
        bump_instance(&env);
    }

    /// Open a proposal; the proposer's signature counts as the first approval.
    /// Sign `digest(next_id, action, memo)` with context `ballast:propose:v1`.
    pub fn propose(env: Env, signer: u32, action: Action, memo: String, approval: Approval) -> u64 {
        let mut cfg = load_config(&env);
        if let Action::SetSigners(s, op, ctl) = &action {
            check_signers(&env, s, *op, *ctl);
        }
        if let Action::SetPolicy(p) = &action {
            check_policy(&env, p);
        }
        if let Action::SetAdmin(a) = &action {
            if *a == env.current_contract_address() {
                panic_with_error!(&env, Error::AdminIsGovernor);
            }
        }
        check_amount(&env, &action);
        if memo.len() > MAX_MEMO {
            panic_with_error!(&env, Error::MemoTooLong);
        }
        let id = cfg.next_id;
        cfg.next_id += 1;
        env.storage().instance().set(&Key::Config, &cfg);

        let threshold = if is_timelocked(&action) { cfg.control_threshold } else { cfg.operational_threshold };
        let mut p = Proposal {
            action,
            memo,
            epoch: cfg.epoch,
            created_at: env.ledger().timestamp(),
            proposer: signer,
            threshold,
            approvals: 0,
            approved_at: 0,
            execute_after: 0,
            expires_at: env.ledger().timestamp() + cfg.policy.proposal_ttl_secs,
            status: Status::Pending,
        };
        Proposed { id, signer, action: p.action.clone(), memo: p.memo.clone() }.publish(&env);
        add_approval(&env, &cfg, id, &mut p, signer, CTX_PROPOSE, &approval);
        complete_if_met(&env, &cfg, id, &mut p);
        save(&env, id, &p);
        bump_instance(&env);
        id
    }

    /// Add one signer's approval. Non-timelocked actions execute as soon as the threshold is met.
    pub fn approve(env: Env, id: u64, signer: u32, approval: Approval) -> Status {
        let cfg = load_config(&env);
        let mut p = load_pending(&env, id);
        add_approval(&env, &cfg, id, &mut p, signer, CTX_APPROVE, &approval);
        complete_if_met(&env, &cfg, id, &mut p);
        save(&env, id, &p);
        bump_instance(&env);
        p.status
    }

    /// Add several signers' approvals of proposal `id` in one transaction. Every signature is
    /// verified; one bad signature or repeated signer rejects the whole call. Executes (or starts the
    /// timelock) once the proposal's threshold is met.
    pub fn approve_batch(env: Env, id: u64, approvals: Vec<SignerApproval>) -> Status {
        if approvals.is_empty() {
            panic_with_error!(&env, Error::EmptyBatch);
        }
        let cfg = load_config(&env);
        let mut p = load_pending(&env, id);
        for a in approvals.iter() {
            add_approval(&env, &cfg, id, &mut p, a.signer, CTX_APPROVE, &a.approval);
        }
        complete_if_met(&env, &cfg, id, &mut p);
        save(&env, id, &p);
        bump_instance(&env);
        p.status
    }

    /// Execute an approved, timelocked proposal once its delay has passed. Anyone may call.
    pub fn execute(env: Env, id: u64) {
        let cfg = load_config(&env);
        let mut p = load(&env, id);
        if p.status != Status::Approved {
            panic_with_error!(&env, Error::NotApproved);
        }
        if p.epoch != cfg.epoch {
            panic_with_error!(&env, Error::StaleSignerSet);
        }
        let now = env.ledger().timestamp();
        if now < p.execute_after {
            panic_with_error!(&env, Error::Timelocked);
        }
        if now > p.expires_at {
            panic_with_error!(&env, Error::Expired);
        }
        run(&env, id, &mut p);
        save(&env, id, &p);
        bump_instance(&env);
    }

    /// Withdraw or veto. The proposer may withdraw its own proposal of any kind while it is still
    /// pending. A control change (SetAdmin, SetPolicy, SetSigners, UnpauseMinting), pending or
    /// approved, can also be vetoed by any signer the change keeps. A pending mint, freeze, clawback
    /// or pause can only be withdrawn by its proposer, so one hostile key cannot block incident response.
    /// Sign `digest(id, action, memo)` with context `ballast:cancel:v1`.
    pub fn cancel(env: Env, id: u64, signer: u32, approval: Approval) {
        let cfg = load_config(&env);
        let mut p = load(&env, id);
        if p.status != Status::Pending && p.status != Status::Approved {
            panic_with_error!(&env, Error::NotPending);
        }
        if p.epoch != cfg.epoch {
            panic_with_error!(&env, Error::StaleSignerSet);
        }
        let withdraw = p.status == Status::Pending && signer == p.proposer;
        if !withdraw {
            if !is_timelocked(&p.action) {
                panic_with_error!(&env, Error::OnlyProposerCanCancel);
            }
            if let Action::SetSigners(next, _, _) = &p.action {
                if let Some(s) = cfg.signers.get(signer) {
                    if !next.iter().any(|n| n == s) {
                        panic_with_error!(&env, Error::CannotVetoOwnRemoval);
                    }
                }
            }
        }
        let msg = payload_digest(&env, p.epoch, id, &p.action, &p.memo);
        verify(&env, &cfg, signer, &msg, CTX_CANCEL, &approval);
        p.status = Status::Cancelled;
        save(&env, id, &p);
        bump_instance(&env);
        Cancelled { id, signer }.publish(&env);
    }

    /// The 32 bytes a signer signs for proposal `id` carrying `action` and `memo`.
    pub fn digest(env: Env, id: u64, action: Action, memo: String) -> BytesN<32> {
        let cfg = load_config(&env);
        let epoch = match env.storage().persistent().get::<_, Proposal>(&Key::Proposal(id)) {
            Some(p) => p.epoch,
            None => cfg.epoch,
        };
        payload_digest(&env, epoch, id, &action, &memo)
    }

    pub fn config(env: Env) -> Config {
        load_config(&env)
    }

    pub fn proposal(env: Env, id: u64) -> Proposal {
        load(&env, id)
    }

    pub fn mint_state(env: Env) -> MintState {
        let cfg = load_config(&env);
        let log = load_mints(&env, &cfg);
        let now = env.ledger().timestamp();
        MintState {
            window_start: log.recent.first().map(|e| e.at).unwrap_or(now),
            minted_in_window: window_sum(&log).unwrap_or(i128::MAX),
            net_issued: log.net_issued,
        }
    }

    /// True when this governor is the asset's current SAC admin.
    pub fn is_admin(env: Env) -> bool {
        let cfg = load_config(&env);
        StellarAssetClient::new(&env, &cfg.asset).admin() == env.current_contract_address()
    }
}

fn is_timelocked(a: &Action) -> bool {
    matches!(a, Action::SetAdmin(_) | Action::SetPolicy(_) | Action::SetSigners(..) | Action::UnpauseMinting)
}

/// `ctx` is CTX_PROPOSE for the proposer's own signature, CTX_APPROVE for every later one.
fn add_approval(env: &Env, cfg: &Config, id: u64, p: &mut Proposal, signer: u32, ctx: &[u8], approval: &Approval) {
    if p.epoch != cfg.epoch {
        panic_with_error!(env, Error::StaleSignerSet);
    }
    if env.ledger().timestamp() > p.expires_at {
        panic_with_error!(env, Error::Expired);
    }
    if signer >= cfg.signers.len() {
        panic_with_error!(env, Error::UnknownSigner);
    }
    let bit = 1u32 << signer;
    if p.approvals & bit != 0 {
        panic_with_error!(env, Error::AlreadyApproved);
    }
    let msg = payload_digest(env, p.epoch, id, &p.action, &p.memo);
    verify(env, cfg, signer, &msg, ctx, approval);
    p.approvals |= bit;
    Approved { id, signer, approvals: p.approvals.count_ones() }.publish(env);
}

/// Once the proposal's own threshold is met: run an operational action, or start a control change's timelock.
fn complete_if_met(env: &Env, cfg: &Config, id: u64, p: &mut Proposal) {
    if p.approvals.count_ones() < p.threshold {
        return;
    }
    p.status = Status::Approved;
    p.approved_at = env.ledger().timestamp();
    p.execute_after = p.approved_at + cfg.policy.timelock_secs;
    p.expires_at = p.execute_after + cfg.policy.proposal_ttl_secs;
    if !is_timelocked(&p.action) {
        run(env, id, p);
    }
}

/// Sum of the mints still in the window; None on overflow.
fn window_sum(m: &MintLog) -> Option<i128> {
    m.recent.iter().try_fold(0i128, |s, e| s.checked_add(e.amount))
}

fn run(env: &Env, id: u64, p: &mut Proposal) {
    let mut cfg = load_config(env);
    let sac = StellarAssetClient::new(env, &cfg.asset);
    match &p.action {
        Action::Mint(to, amount) => {
            if cfg.mint_paused {
                panic_with_error!(env, Error::MintingPaused);
            }
            let mut m = load_mints(env, &cfg);
            // Overflow is reported as the limit it would break, never as a host panic.
            let in_window = window_sum(&m).and_then(|s| s.checked_add(*amount));
            if in_window.map_or(true, |s| s > cfg.policy.mint_window_limit) {
                panic_with_error!(env, Error::MintWindowExceeded);
            }
            if m.recent.len() >= MAX_MINTS_IN_WINDOW {
                panic_with_error!(env, Error::TooManyMintsInWindow);
            }
            let net = match m.net_issued.checked_add(*amount) {
                Some(n) if n <= cfg.policy.supply_cap => n,
                _ => panic_with_error!(env, Error::SupplyCapExceeded),
            };
            m.recent.push_back(MintEntry { at: env.ledger().timestamp(), amount: *amount });
            m.net_issued = net;
            env.storage().instance().set(&Key::Mint, &m);
            sac.mint(to, amount);
        }
        Action::Clawback(from, amount) => {
            // Clawing back supply minted before the governor must not create new headroom under the cap.
            let mut m = load_mints(env, &cfg);
            m.net_issued = m.net_issued.saturating_sub(*amount).max(0);
            env.storage().instance().set(&Key::Mint, &m);
            sac.clawback(from, amount);
        }
        Action::SetAuthorized(id, ok) => sac.set_authorized(id, ok),
        Action::SetAdmin(new_admin) => sac.set_admin(new_admin),
        Action::SetPolicy(policy) => {
            cfg.policy = policy.clone();
            env.storage().instance().set(&Key::Config, &cfg);
        }
        Action::SetSigners(signers, op, ctl) => {
            cfg.signers = signers.clone();
            cfg.operational_threshold = *op;
            cfg.control_threshold = *ctl;
            cfg.epoch += 1;
            env.storage().instance().set(&Key::Config, &cfg);
        }
        Action::PauseMinting | Action::UnpauseMinting => {
            cfg.mint_paused = p.action == Action::PauseMinting;
            env.storage().instance().set(&Key::Config, &cfg);
        }
    }
    p.status = Status::Executed;
    Executed { id, action: p.action.clone(), memo: p.memo.clone() }.publish(env);
}

fn verify(env: &Env, cfg: &Config, signer: u32, msg: &BytesN<32>, ctx: &[u8], a: &Approval) {
    let s = match cfg.signers.get(signer) {
        Some(s) => s,
        None => panic_with_error!(env, Error::UnknownSigner),
    };
    let m: Bytes = msg.clone().into();
    // Traps on an invalid signature.
    env.crypto().ml_dsa_65_verify(&s.ml_dsa_pk, &m, &a.ml_dsa_sig, &Bytes::from_slice(env, ctx));
    match (&s.ed25519_pk, &a.ed25519_sig) {
        (Some(pk), Some(sig)) => {
            // Ed25519 binds the context by signing ctx || digest.
            let mut ed_msg = Bytes::from_slice(env, ctx);
            ed_msg.append(&m);
            env.crypto().ed25519_verify(pk, &ed_msg, sig);
        }
        (Some(_), None) => panic_with_error!(env, Error::MissingEd25519),
        (None, Some(_)) => panic_with_error!(env, Error::UnexpectedEd25519),
        (None, None) => {}
    }
}

fn payload_digest(env: &Env, epoch: u32, id: u64, action: &Action, memo: &String) -> BytesN<32> {
    let payload = SignedPayload {
        network: env.ledger().network_id(),
        governor: env.current_contract_address(),
        epoch,
        proposal: id,
        action: action.clone(),
        memo: memo.clone(),
    };
    env.crypto().sha256(&payload.to_xdr(env)).into()
}

fn check_signers(env: &Env, signers: &Vec<Signer>, op: u32, ctl: u32) {
    let n = signers.len();
    if n > MAX_SIGNERS {
        panic_with_error!(env, Error::TooManySigners);
    }
    // 1 <= operational <= control <= n.
    if op == 0 || op > ctl || ctl > n {
        panic_with_error!(env, Error::BadThreshold);
    }
    for i in 0..n {
        for j in (i + 1)..n {
            let (a, b) = (signers.get_unchecked(i), signers.get_unchecked(j));
            if a.ml_dsa_pk == b.ml_dsa_pk || (a.ed25519_pk.is_some() && a.ed25519_pk == b.ed25519_pk) {
                panic_with_error!(env, Error::DuplicateSigner);
            }
        }
    }
}

fn check_policy(env: &Env, p: &Policy) {
    let secs = |v: u64, min: u64| v >= min && v <= MAX_DURATION;
    if !secs(p.mint_window_secs, 60) || !secs(p.timelock_secs, 60) || !secs(p.proposal_ttl_secs, 300) || p.mint_window_limit < 0 || p.supply_cap < 0 {
        panic_with_error!(env, Error::BadPolicy);
    }
}

fn check_amount(env: &Env, a: &Action) {
    if let Action::Mint(_, amt) | Action::Clawback(_, amt) = a {
        if *amt <= 0 {
            panic_with_error!(env, Error::BadAmount);
        }
    }
}

/// Mint log with entries older than the rolling window dropped.
fn load_mints(env: &Env, cfg: &Config) -> MintLog {
    let mut m: MintLog = env.storage().instance().get(&Key::Mint).unwrap();
    let now = env.ledger().timestamp();
    while let Some(e) = m.recent.first() {
        if e.at + cfg.policy.mint_window_secs > now {
            break;
        }
        m.recent.pop_front();
    }
    m
}

fn load_config(env: &Env) -> Config {
    env.storage().instance().get(&Key::Config).unwrap()
}

fn load(env: &Env, id: u64) -> Proposal {
    match env.storage().persistent().get(&Key::Proposal(id)) {
        Some(p) => p,
        None => panic_with_error!(env, Error::NoSuchProposal),
    }
}

fn load_pending(env: &Env, id: u64) -> Proposal {
    let p = load(env, id);
    if p.status != Status::Pending {
        panic_with_error!(env, Error::NotPending);
    }
    p
}

/// Every write extends the entry to the network's maximum TTL once less than half of it is left.
fn save(env: &Env, id: u64, p: &Proposal) {
    let k = Key::Proposal(id);
    let max = env.storage().max_ttl();
    env.storage().persistent().set(&k, p);
    env.storage().persistent().extend_ttl(&k, max / 2, max);
}

/// Extends the instance (config, mint log) and the contract code, as `save` does for a proposal.
fn bump_instance(env: &Env) {
    let max = env.storage().max_ttl();
    env.storage().instance().extend_ttl(max / 2, max);
}
