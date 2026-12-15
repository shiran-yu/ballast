extern crate std;

use super::*;
use ed25519_dalek::Signer as _;
use ml_dsa::{signature::Keypair, MlDsa65, SigningKey};
use soroban_sdk::testutils::{Address as _, IssuerFlags, Ledger};
use soroban_sdk::token::{StellarAssetClient, TokenClient};

const DAY: u64 = 86_400;

struct Key {
    ml: SigningKey<MlDsa65>,
    ed: Option<ed25519_dalek::SigningKey>,
}

impl Key {
    fn new(seed: u8, hybrid: bool) -> Self {
        let ml = SigningKey::<MlDsa65>::from_seed(&[seed; 32].into());
        let ed = hybrid.then(|| ed25519_dalek::SigningKey::from_bytes(&[seed ^ 0xff; 32]));
        Key { ml, ed }
    }

    fn signer(&self, env: &Env) -> Signer {
        let pk = self.ml.verifying_key().encode();
        Signer {
            ml_dsa_pk: BytesN::from_array(env, &pk.as_slice().try_into().unwrap()),
            ed25519_pk: self.ed.as_ref().map(|k| BytesN::from_array(env, &k.verifying_key().to_bytes())),
        }
    }

    fn sign(&self, env: &Env, digest: &BytesN<32>, ctx: &[u8]) -> Approval {
        let d = digest.to_array();
        let sig = self.ml.expanded_key().sign_deterministic(&d, ctx).unwrap().encode();
        let ed25519_sig = self.ed.as_ref().map(|k| {
            let mut m = std::vec::Vec::from(ctx);
            m.extend_from_slice(&d);
            BytesN::from_array(env, &k.sign(&m).to_bytes())
        });
        Approval { ml_dsa_sig: BytesN::from_array(env, &sig.as_slice().try_into().unwrap()), ed25519_sig }
    }
}

struct T<'a> {
    env: Env,
    gov: GovernorClient<'a>,
    token: TokenClient<'a>,
    sac: StellarAssetClient<'a>,
    keys: std::vec::Vec<Key>,
}

fn policy() -> Policy {
    Policy {
        mint_window_secs: DAY,
        mint_window_limit: 1_000,
        supply_cap: 2_500,
        timelock_secs: 2 * DAY,
        proposal_ttl_secs: 7 * DAY,
    }
}

fn setup_with(keys: std::vec::Vec<Key>, threshold: u32) -> T<'static> {
    setup_full(keys, threshold, threshold, policy())
}

fn setup_full(keys: std::vec::Vec<Key>, op: u32, ctl: u32, pol: Policy) -> T<'static> {
    let env = Env::default();
    env.cost_estimate().budget().reset_unlimited();
    env.ledger().set_timestamp(1_000_000);
    let issuer = Address::generate(&env);
    let asset = env.register_stellar_asset_contract_v2(issuer.clone());
    asset.issuer().set_flag(IssuerFlags::RevocableFlag);
    asset.issuer().set_flag(IssuerFlags::ClawbackEnabledFlag);
    let mut signers = Vec::new(&env);
    for k in &keys {
        signers.push_back(k.signer(&env));
    }
    let gov_id = env.register(Governor, (asset.address(), signers, op, ctl, pol));
    let sac = StellarAssetClient::new(&env, &asset.address());
    // Issuer hands the admin to the governor; from here on no auth is mocked.
    env.mock_all_auths();
    sac.set_admin(&gov_id);
    env.set_auths(&[]);
    T {
        gov: GovernorClient::new(&env, &gov_id),
        token: TokenClient::new(&env, &asset.address()),
        sac,
        keys,
        env,
    }
}

fn setup() -> T<'static> {
    setup_with(std::vec![Key::new(1, false), Key::new(2, false), Key::new(3, false)], 2)
}

impl T<'_> {
    fn memo(&self, s: &str) -> String {
        String::from_str(&self.env, s)
    }

    fn propose(&self, signer: u32, action: &Action, memo: &str) -> u64 {
        let id = self.gov.config().next_id;
        let m = self.memo(memo);
        let d = self.gov.digest(&id, action, &m);
        let a = self.keys[signer as usize].sign(&self.env, &d, CTX_PROPOSE);
        self.gov.propose(&signer, action, &m, &a)
    }

    fn approval(&self, id: u64, signer: u32, ctx: &[u8]) -> Approval {
        let p = self.gov.proposal(&id);
        let d = self.gov.digest(&id, &p.action, &p.memo);
        self.keys[signer as usize].sign(&self.env, &d, ctx)
    }

    fn approve(&self, id: u64, signer: u32) -> Status {
        self.gov.approve(&id, &signer, &self.approval(id, signer, CTX_APPROVE))
    }

    /// Error code of proposing `action` as `signer`, or None if it succeeded.
    fn try_propose(&self, signer: u32, action: &Action, memo: &str) -> Option<u32> {
        let id = self.gov.config().next_id;
        let m = self.memo(memo);
        let d = self.gov.digest(&id, action, &m);
        let a = self.keys[signer as usize].sign(&self.env, &d, CTX_PROPOSE);
        code(self.gov.try_propose(&signer, action, &m, &a))
    }

    fn batch(&self, id: u64, signers: &[u32]) -> Vec<SignerApproval> {
        let mut v = Vec::new(&self.env);
        for &s in signers {
            v.push_back(SignerApproval { signer: s, approval: self.approval(id, s, CTX_APPROVE) });
        }
        v
    }

    fn cancel_code(&self, id: u64, signer: u32) -> Option<u32> {
        code(self.gov.try_cancel(&id, &signer, &self.approval(id, signer, CTX_CANCEL)))
    }

    fn advance(&self, secs: u64) {
        let t = self.env.ledger().timestamp();
        self.env.ledger().set_timestamp(t + secs);
    }
}

/// Contract error code of a failed `try_` call.
fn code<T, E>(r: Result<T, Result<soroban_sdk::Error, E>>) -> Option<u32> {
    r.err().and_then(|e| e.ok()).map(|e| e.get_code())
}

#[test]
fn governor_is_admin() {
    let t = setup();
    assert!(t.gov.is_admin());
}

#[test]
fn two_of_three_mints() {
    let t = setup();
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to.clone(), 400), "seed treasury");
    assert_eq!(t.gov.proposal(&id).status, Status::Pending);
    assert_eq!(t.token.balance(&to), 0);
    assert_eq!(t.approve(id, 2), Status::Executed);
    assert_eq!(t.token.balance(&to), 400);
    assert_eq!(t.gov.mint_state().net_issued, 400);
}

#[test]
fn wrong_key_signature_rejected() {
    let t = setup();
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to, 1), "x");
    // Signer 1 slot, signed by key 2.
    let a = t.approval(id, 2, CTX_APPROVE);
    assert!(t.gov.try_approve(&id, &1, &a).is_err());
}

#[test]
fn cancel_context_cannot_approve() {
    let t = setup();
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to, 1), "x");
    let a = t.approval(id, 1, CTX_CANCEL);
    assert!(t.gov.try_approve(&id, &1, &a).is_err());
}

#[test]
fn signature_bound_to_action() {
    let t = setup();
    let to = Address::generate(&t.env);
    let id = t.gov.config().next_id;
    let m = t.memo("x");
    let d = t.gov.digest(&id, &Action::Mint(to.clone(), 1), &m);
    let a = t.keys[0].sign(&t.env, &d, CTX_PROPOSE);
    assert!(t.gov.try_propose(&0, &Action::Mint(to, 1_000), &m, &a).is_err());
}

#[test]
fn double_approval_rejected() {
    let t = setup_with(std::vec![Key::new(1, false), Key::new(2, false), Key::new(3, false)], 3);
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to, 1), "x");
    let a = t.approval(id, 0, CTX_APPROVE);
    assert_eq!(code(t.gov.try_approve(&id, &0, &a)), Some(Error::AlreadyApproved as u32));
}

#[test]
fn unknown_signer_rejected() {
    let t = setup();
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to, 1), "x");
    let a = t.approval(id, 1, CTX_APPROVE);
    assert_eq!(code(t.gov.try_approve(&id, &7, &a)), Some(Error::UnknownSigner as u32));
}

#[test]
fn mint_window_and_supply_cap() {
    let t = setup();
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to.clone(), 900), "a");
    t.approve(id, 1);
    let id = t.propose(0, &Action::Mint(to.clone(), 200), "b");
    assert_eq!(code(t.gov.try_approve(&id, &1, &t.approval(id, 1, CTX_APPROVE))), Some(Error::MintWindowExceeded as u32));
    t.advance(DAY);
    assert_eq!(t.approve(id, 1), Status::Executed);
    let id = t.propose(0, &Action::Mint(to.clone(), 800), "c");
    t.approve(id, 1);
    t.advance(DAY);
    let id = t.propose(0, &Action::Mint(to.clone(), 601), "d");
    assert_eq!(code(t.gov.try_approve(&id, &1, &t.approval(id, 1, CTX_APPROVE))), Some(Error::SupplyCapExceeded as u32));
    assert_eq!(t.token.balance(&to), 1_900);
}

#[test]
fn clawback_and_freeze() {
    let t = setup();
    let holder = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(holder.clone(), 500), "issue");
    t.approve(id, 1);
    let id = t.propose(1, &Action::SetAuthorized(holder.clone(), false), "freeze: case 42");
    t.approve(id, 2);
    assert!(!t.sac.authorized(&holder));
    let id = t.propose(1, &Action::Clawback(holder.clone(), 200), "clawback: case 42");
    t.approve(id, 0);
    assert_eq!(t.token.balance(&holder), 300);
    assert_eq!(t.gov.mint_state().net_issued, 300);
}

#[test]
fn set_admin_is_timelocked() {
    let t = setup();
    let new_admin = Address::generate(&t.env);
    let id = t.propose(0, &Action::SetAdmin(new_admin.clone()), "rotate");
    assert_eq!(t.approve(id, 1), Status::Approved);
    assert_eq!(code(t.gov.try_execute(&id)), Some(Error::Timelocked as u32));
    t.advance(2 * DAY);
    t.gov.execute(&id);
    assert_eq!(t.sac.admin(), new_admin);
    assert!(!t.gov.is_admin());
}

#[test]
fn single_signer_vetoes_timelocked_change() {
    let t = setup();
    let id = t.propose(0, &Action::SetAdmin(Address::generate(&t.env)), "rotate");
    t.approve(id, 1);
    let a = t.approval(id, 2, CTX_CANCEL);
    t.gov.cancel(&id, &2, &a);
    t.advance(2 * DAY);
    assert_eq!(code(t.gov.try_execute(&id)), Some(Error::NotApproved as u32));
    assert!(t.gov.is_admin());
}

#[test]
fn approved_change_expires() {
    let t = setup();
    let id = t.propose(0, &Action::SetAdmin(Address::generate(&t.env)), "rotate");
    t.approve(id, 1);
    t.advance(2 * DAY + 7 * DAY + 1);
    assert_eq!(code(t.gov.try_execute(&id)), Some(Error::Expired as u32));
}

#[test]
fn proposal_expires_while_collecting() {
    let t = setup();
    let id = t.propose(0, &Action::Mint(Address::generate(&t.env), 1), "x");
    t.advance(7 * DAY + 1);
    assert_eq!(code(t.gov.try_approve(&id, &1, &t.approval(id, 1, CTX_APPROVE))), Some(Error::Expired as u32));
}

#[test]
fn rotating_signers_invalidates_pending() {
    let t = setup();
    let stale = t.propose(0, &Action::Mint(Address::generate(&t.env), 1), "old");
    let mut next = Vec::new(&t.env);
    for s in [4u8, 5, 6] {
        next.push_back(Key::new(s, false).signer(&t.env));
    }
    let id = t.propose(0, &Action::SetSigners(next, 2, 2), "rotate keys");
    t.approve(id, 1);
    t.advance(2 * DAY);
    t.gov.execute(&id);
    assert_eq!(t.gov.config().epoch, 1);
    assert_eq!(code(t.gov.try_approve(&stale, &1, &t.approval(stale, 1, CTX_APPROVE))), Some(Error::StaleSignerSet as u32));
}

#[test]
fn hybrid_signer_needs_both_signatures() {
    let t = setup_with(std::vec![Key::new(1, true), Key::new(2, true)], 2);
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to.clone(), 5), "hybrid");
    let mut a = t.approval(id, 1, CTX_APPROVE);
    a.ed25519_sig = None;
    assert_eq!(code(t.gov.try_approve(&id, &1, &a)), Some(Error::MissingEd25519 as u32));
    assert_eq!(t.approve(id, 1), Status::Executed);
    assert_eq!(t.token.balance(&to), 5);
}

#[test]
fn bad_config_rejected() {
    let env = Env::default();
    let issuer = Address::generate(&env);
    let asset = env.register_stellar_asset_contract_v2(issuer);
    let k = Key::new(1, false).signer(&env);
    let dup = Vec::from_array(&env, [k.clone(), k]);
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(Governor, (asset.address(), dup, 1u32, 1u32, policy()));
    }));
    assert!(r.is_err());
}

#[test]
fn non_positive_amount_rejected() {
    let t = setup();
    let a = Action::Mint(Address::generate(&t.env), 0);
    let id = t.gov.config().next_id;
    let m = t.memo("x");
    let d = t.gov.digest(&id, &a, &m);
    let ap = t.keys[0].sign(&t.env, &d, CTX_PROPOSE);
    assert_eq!(code(t.gov.try_propose(&0, &a, &m, &ap)), Some(Error::BadAmount as u32));
}

#[test]
fn mldsa_verify_cost_is_reported() {
    let t = setup();
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to, 1), "x");
    let a = t.approval(id, 1, CTX_APPROVE);
    t.env.cost_estimate().budget().reset_default();
    t.gov.approve(&id, &1, &a);
    let cpu = t.env.cost_estimate().budget().cpu_instruction_cost();
    std::println!("approve+mint cpu instructions: {cpu}");
    // README quotes "about 3 million"; keep the claim pinned.
    assert!((2_500_000..3_500_000).contains(&cpu), "cpu {cpu}");
}

/// Shared with test/governor.test.ts: the TypeScript client must produce the same bytes.
const FIXTURE_GOV: &str = "CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L";
const FIXTURE_TO: &str = "GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N";
const FIXTURE_DIGEST: &str = "6d8ef1da6b78cffa796ee39c942dbe51535e23753815b73a6fab322f0e011289";
const FIXTURE_PK1_SHA256: &str = "83ee80fcbcaf4872ed023e55cb10d7a2b4f1336a182115ea9c000f7449a7a9b0";

fn hex(b: &[u8]) -> std::string::String {
    b.iter().map(|x| std::format!("{x:02x}")).collect()
}

#[test]
fn digest_matches_typescript_client() {
    let env = Env::default();
    env.ledger().set_network_id([7; 32]);
    let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let gov = Address::from_str(&env, FIXTURE_GOV);
    let signers = Vec::from_array(&env, [Key::new(1, false).signer(&env)]);
    env.register_at(&gov, Governor, (asset.address(), signers, 1u32, 1u32, policy()));
    let action = Action::Mint(Address::from_str(&env, FIXTURE_TO), 5);
    let d = GovernorClient::new(&env, &gov).digest(&0, &action, &String::from_str(&env, "fixture"));
    assert_eq!(hex(&d.to_array()), FIXTURE_DIGEST);
}

#[test]
fn mldsa_keygen_matches_typescript_client() {
    let env = Env::default();
    let pk = Key::new(1, false).signer(&env).ml_dsa_pk;
    let h: BytesN<32> = env.crypto().sha256(&pk.into()).into();
    assert_eq!(hex(&h.to_array()), FIXTURE_PK1_SHA256);
}

#[test]
fn mint_window_is_rolling() {
    let t = setup();
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to.clone(), 600), "a");
    t.approve(id, 1);
    t.advance(DAY - 1);
    let id = t.propose(0, &Action::Mint(to.clone(), 400), "b");
    t.approve(id, 1);
    // The 600 has left the window, the 400 has not: 400 + 700 > 1,000.
    t.advance(2);
    assert_eq!(t.gov.mint_state().minted_in_window, 400);
    let id = t.propose(0, &Action::Mint(to.clone(), 700), "c");
    assert_eq!(code(t.gov.try_approve(&id, &1, &t.approval(id, 1, CTX_APPROVE))), Some(Error::MintWindowExceeded as u32));
    let id = t.propose(0, &Action::Mint(to.clone(), 600), "d");
    assert_eq!(t.approve(id, 1), Status::Executed);
    assert_eq!(t.token.balance(&to), 1_600);
}

#[test]
fn clawback_of_older_supply_frees_no_cap() {
    let t = setup();
    let holder = Address::generate(&t.env);
    // Supply that existed before the governor (minted here with mocked auth).
    t.env.mock_all_auths();
    t.sac.mint(&holder, &1_000);
    t.env.set_auths(&[]);
    let id = t.propose(0, &Action::Clawback(holder.clone(), 1_000), "recover");
    t.approve(id, 1);
    assert_eq!(t.token.balance(&holder), 0);
    assert_eq!(t.gov.mint_state().net_issued, 0);
}

#[test]
fn signer_cannot_veto_own_removal() {
    let t = setup();
    let next = Vec::from_array(&t.env, [t.keys[0].signer(&t.env), t.keys[1].signer(&t.env)]);
    let id = t.propose(0, &Action::SetSigners(next, 2, 2), "remove signer 2");
    t.approve(id, 1);
    let veto = t.approval(id, 2, CTX_CANCEL);
    assert_eq!(code(t.gov.try_cancel(&id, &2, &veto)), Some(Error::CannotVetoOwnRemoval as u32));
    t.advance(2 * DAY);
    t.gov.execute(&id);
    assert_eq!(t.gov.config().signers.len(), 2);
}

#[test]
fn long_memo_rejected() {
    let t = setup();
    let to = Address::generate(&t.env);
    let action = Action::Mint(to, 1);
    let memo = t.memo(&"x".repeat(257));
    let d = t.gov.digest(&0, &action, &memo);
    let a = t.keys[0].sign(&t.env, &d, CTX_PROPOSE);
    assert_eq!(code(t.gov.try_propose(&0, &action, &memo, &a)), Some(Error::MemoTooLong as u32));
}

fn unhex(s: &str) -> std::vec::Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

/// The fixture governor (2 of 3) on network [7; 32], and the action and memo FIXTURE_DIGEST covers.
fn fixture_governor(env: &Env) -> (GovernorClient<'_>, Action, String) {
    env.cost_estimate().budget().reset_unlimited();
    env.ledger().set_network_id([7; 32]);
    let asset = env.register_stellar_asset_contract_v2(Address::generate(env));
    let gov = Address::from_str(env, FIXTURE_GOV);
    let signers = Vec::from_array(env, [Key::new(1, false).signer(env), Key::new(2, false).signer(env), Key::new(3, false).signer(env)]);
    env.register_at(&gov, Governor, (asset.address(), signers, 3u32, 3u32, policy()));
    (GovernorClient::new(env, &gov), Action::Mint(Address::from_str(env, FIXTURE_TO), 5), String::from_str(env, "fixture"))
}

/// A fixture file of @noble/post-quantum, deterministic (rnd = 0), seed [1; 32], over FIXTURE_DIGEST; checked against the Rust signer.
fn ts_fixture(env: &Env, hex_text: &str, ctx: &[u8]) -> Approval {
    let ts_sig = unhex(hex_text.trim());
    let rust_sig = Key::new(1, false).ml.expanded_key().sign_deterministic(&unhex(FIXTURE_DIGEST), ctx).unwrap().encode();
    assert_eq!(ts_sig.as_slice(), rust_sig.as_slice(), "FIPS 204 deterministic signatures differ");
    Approval { ml_dsa_sig: BytesN::from_array(env, &ts_sig.try_into().unwrap()), ed25519_sig: None }
}

#[test]
fn contract_accepts_typescript_signature() {
    // An approval made by the TypeScript client (fixtures/ts_approval_sig.hex, context ballast:approve:v1).
    let env = Env::default();
    let (client, action, memo) = fixture_governor(&env);
    let d = client.digest(&0, &action, &memo);
    let first = Key::new(2, false).sign(&env, &d, CTX_PROPOSE);
    assert_eq!(client.propose(&1, &action, &memo, &first), 0);
    client.approve(&0, &0, &ts_fixture(&env, include_str!("../fixtures/ts_approval_sig.hex"), CTX_APPROVE));
    assert_eq!(client.proposal(&0).approvals, 0b011);

    // A proposal signed by the TypeScript client (fixtures/ts_propose_sig.hex, context ballast:propose:v1).
    let env = Env::default();
    let (client, action, memo) = fixture_governor(&env);
    assert_eq!(client.propose(&0, &action, &memo, &ts_fixture(&env, include_str!("../fixtures/ts_propose_sig.hex"), CTX_PROPOSE)), 0);
    assert_eq!(client.proposal(&0).approvals, 0b001);
}

#[test]
fn propose_and_approve_signatures_do_not_replay() {
    let t = setup();
    let to = Address::generate(&t.env);
    let action = Action::Mint(to, 1);
    let m = t.memo("x");
    let id = t.gov.config().next_id;
    let d = t.gov.digest(&id, &action, &m);
    // Signer 0 signs a proposal; signer 1 front-runs it with the same action at the same id...
    let victim = t.keys[0].sign(&t.env, &d, CTX_PROPOSE);
    assert_eq!(t.propose(1, &action, "x"), id);
    // ...but signer 0's proposal signature does not count as its approval of #id.
    assert!(t.gov.try_approve(&id, &0, &victim).is_err());
    assert_eq!(t.gov.proposal(&id).approvals, 0b010);
    // Nor does an approval signature open a proposal.
    let id = t.gov.config().next_id;
    let d = t.gov.digest(&id, &action, &m);
    let approval = t.keys[0].sign(&t.env, &d, CTX_APPROVE);
    assert!(t.gov.try_propose(&0, &action, &m, &approval).is_err());
    assert_eq!(t.gov.config().next_id, id);
}

#[test]
fn pause_is_instant_and_unpause_is_a_control_change() {
    let t = setup_full(std::vec![Key::new(1, false), Key::new(2, false), Key::new(3, false), Key::new(4, false)], 2, 3, policy());
    let holder = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(holder.clone(), 500), "issue");
    t.approve(id, 1);
    // Pause: operational threshold, runs on the approval that meets it, no timelock.
    let pause = t.propose(2, &Action::PauseMinting, "incident 9");
    assert_eq!(t.gov.proposal(&pause).threshold, 2);
    assert!(!t.gov.config().mint_paused);
    assert_eq!(t.approve(pause, 3), Status::Executed);
    assert!(t.gov.config().mint_paused);
    // Every mint now fails, at its threshold approval.
    let mint = t.propose(0, &Action::Mint(holder.clone(), 1), "while paused");
    assert_eq!(code(t.gov.try_approve(&mint, &1, &t.approval(mint, 1, CTX_APPROVE))), Some(Error::MintingPaused as u32));
    // Freeze and clawback still work.
    let id = t.propose(0, &Action::SetAuthorized(holder.clone(), false), "freeze");
    assert_eq!(t.approve(id, 1), Status::Executed);
    let id = t.propose(0, &Action::Clawback(holder.clone(), 200), "clawback");
    assert_eq!(t.approve(id, 1), Status::Executed);
    assert_eq!(t.token.balance(&holder), 300);
    let id = t.propose(0, &Action::SetAuthorized(holder.clone(), true), "unfreeze");
    t.approve(id, 1);
    // Unpause: control threshold, timelocked, and a kept signer can veto it.
    let unpause = t.propose(0, &Action::UnpauseMinting, "incident 9 closed");
    assert_eq!(t.gov.proposal(&unpause).threshold, 3);
    assert_eq!(t.approve(unpause, 1), Status::Pending);
    assert_eq!(t.approve(unpause, 2), Status::Approved);
    assert_eq!(code(t.gov.try_execute(&unpause)), Some(Error::Timelocked as u32));
    assert_eq!(t.cancel_code(unpause, 3), None);
    assert!(t.gov.config().mint_paused);
    let unpause = t.propose(0, &Action::UnpauseMinting, "incident 9 closed");
    t.gov.approve_batch(&unpause, &t.batch(unpause, &[1, 2]));
    t.advance(2 * DAY);
    t.gov.execute(&unpause);
    assert!(!t.gov.config().mint_paused);
    // The mint that failed while paused is still pending and now executes.
    assert_eq!(t.approve(mint, 1), Status::Executed);
    assert_eq!(t.token.balance(&holder), 301);
}

#[test]
fn pause_has_no_veto_but_its_proposer_may_withdraw() {
    let t = setup_full(std::vec![Key::new(1, false), Key::new(2, false), Key::new(3, false)], 2, 3, policy());
    let id = t.propose(0, &Action::PauseMinting, "pause");
    assert_eq!(t.cancel_code(id, 1), Some(Error::OnlyProposerCanCancel as u32));
    assert_eq!(t.cancel_code(id, 0), None);
    assert_eq!(t.gov.proposal(&id).status, Status::Cancelled);
}

#[test]
fn governor_cannot_be_its_own_admin() {
    let t = setup();
    let me = t.gov.address.clone();
    assert_eq!(t.try_propose(0, &Action::SetAdmin(me), "self"), Some(Error::AdminIsGovernor as u32));
    assert_eq!(t.try_propose(0, &Action::SetAdmin(Address::generate(&t.env)), "other"), None);
}

#[test]
fn only_proposer_withdraws_pending_mint() {
    let t = setup();
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to.clone(), 10), "x");
    // Another signer cannot block an operational action...
    assert_eq!(code(t.gov.try_cancel(&id, &2, &t.approval(id, 2, CTX_CANCEL))), Some(Error::OnlyProposerCanCancel as u32));
    // ...but the proposer can withdraw it.
    t.gov.cancel(&id, &0, &t.approval(id, 0, CTX_CANCEL));
    assert_eq!(code(t.gov.try_approve(&id, &1, &t.approval(id, 1, CTX_APPROVE))), Some(Error::NotPending as u32));
    assert_eq!(t.token.balance(&to), 0);
}

#[test]
fn timelock_is_fixed_when_approved() {
    let t = setup();
    let new_admin = Address::generate(&t.env);
    let slow = t.propose(0, &Action::SetAdmin(new_admin), "rotate");
    t.approve(slow, 1);
    let mut p = policy();
    p.timelock_secs = 60;
    let fast = t.propose(0, &Action::SetPolicy(p), "shorten");
    t.approve(fast, 1);
    t.advance(2 * DAY);
    t.gov.execute(&fast);
    // The SetAdmin approved earlier still waits for its own 48 h, counted from its approval.
    assert_eq!(t.gov.proposal(&slow).execute_after, t.gov.proposal(&slow).approved_at + 2 * DAY);
    t.gov.execute(&slow);
}

#[test]
fn policy_bounds_and_hybrid_duplicates_rejected() {
    let t = setup();
    for f in [
        |p: &mut Policy| p.timelock_secs = 59,
        |p: &mut Policy| p.proposal_ttl_secs = 299,
        |p: &mut Policy| p.mint_window_secs = 366 * DAY,
    ] {
        let mut p = policy();
        f(&mut p);
        let a = Action::SetPolicy(p);
        let id = t.gov.config().next_id;
        let d = t.gov.digest(&id, &a, &t.memo("x"));
        let sig = t.keys[0].sign(&t.env, &d, CTX_PROPOSE);
        assert_eq!(code(t.gov.try_propose(&0, &a, &t.memo("x"), &sig)), Some(Error::BadPolicy as u32));
    }
    let mut s1 = Key::new(7, true).signer(&t.env);
    let s2 = Key::new(8, true).signer(&t.env);
    s1.ed25519_pk = s2.ed25519_pk.clone();
    let a = Action::SetSigners(Vec::from_array(&t.env, [s1, s2]), 1, 1);
    let id = t.gov.config().next_id;
    let d = t.gov.digest(&id, &a, &t.memo("x"));
    let sig = t.keys[0].sign(&t.env, &d, CTX_PROPOSE);
    assert_eq!(code(t.gov.try_propose(&0, &a, &t.memo("x"), &sig)), Some(Error::DuplicateSigner as u32));
}

#[test]
fn set_policy_is_timelocked_and_applies() {
    let t = setup();
    let mut p = policy();
    p.mint_window_limit = 50;
    let id = t.propose(0, &Action::SetPolicy(p.clone()), "tighten");
    assert_eq!(t.approve(id, 1), Status::Approved);
    assert_eq!(t.gov.config().policy.mint_window_limit, 1_000);
    t.advance(2 * DAY);
    t.gov.execute(&id);
    assert_eq!(t.gov.config().policy, p);
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to, 51), "x");
    assert_eq!(code(t.gov.try_approve(&id, &1, &t.approval(id, 1, CTX_APPROVE))), Some(Error::MintWindowExceeded as u32));
    // A zero timelock is refused.
    let mut z = policy();
    z.timelock_secs = 0;
    let d = t.gov.digest(&t.gov.config().next_id, &Action::SetPolicy(z.clone()), &t.memo("x"));
    let a = t.keys[0].sign(&t.env, &d, CTX_PROPOSE);
    assert_eq!(code(t.gov.try_propose(&0, &Action::SetPolicy(z), &t.memo("x"), &a)), Some(Error::BadPolicy as u32));
}

fn ttls(t: &T, id: u64) -> (u32, u32) {
    use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
    t.env.as_contract(&t.gov.address, || {
        (t.env.storage().instance().get_ttl(), t.env.storage().persistent().get_ttl(&super::Key::Proposal(id)))
    })
}

#[test]
fn storage_lives_to_the_network_maximum() {
    let t = setup();
    let id = t.propose(0, &Action::SetAdmin(Address::generate(&t.env)), "rotate");
    let max = t.env.storage().max_ttl();
    assert_eq!(ttls(&t, id), (max, max));
    // Three quarters of the way to archival, the next state change extends both again.
    let seq = t.env.ledger().sequence();
    t.env.ledger().set_sequence_number(seq + max / 4 * 3);
    t.approve(id, 1);
    let max = t.env.storage().max_ttl();
    assert_eq!(ttls(&t, id), (max, max));
}

#[test]
fn mint_overflow_is_a_typed_error() {
    let mut p = policy();
    p.mint_window_limit = i128::MAX;
    p.supply_cap = i128::MAX;
    let t = setup_full(std::vec![Key::new(1, false)], 1, 1, p);
    let to = Address::generate(&t.env);
    t.propose(0, &Action::Mint(to.clone(), 1), "first");
    // 1 + i128::MAX overflows the window sum, then (window passed) the net issuance.
    assert_eq!(t.try_propose(0, &Action::Mint(to.clone(), i128::MAX), "max"), Some(Error::MintWindowExceeded as u32));
    t.advance(DAY);
    assert_eq!(t.try_propose(0, &Action::Mint(to.clone(), i128::MAX), "max"), Some(Error::SupplyCapExceeded as u32));
    assert_eq!(t.token.balance(&to), 1);
}

#[test]
fn at_most_64_mints_per_window() {
    let t = setup_with(std::vec![Key::new(1, false)], 1);
    let to = Address::generate(&t.env);
    for i in 0..64 {
        t.propose(0, &Action::Mint(to.clone(), 1), &std::format!("m{i}"));
    }
    assert_eq!(t.try_propose(0, &Action::Mint(to.clone(), 1), "m64"), Some(Error::TooManyMintsInWindow as u32));
    t.advance(DAY);
    t.propose(0, &Action::Mint(to.clone(), 1), "next window");
    assert_eq!(t.token.balance(&to), 65);
}

#[test]
fn ed25519_signature_from_a_plain_signer_rejected() {
    let t = setup();
    let id = t.propose(0, &Action::Mint(Address::generate(&t.env), 1), "x");
    let mut a = t.approval(id, 1, CTX_APPROVE);
    a.ed25519_sig = Some(BytesN::from_array(&t.env, &[0; 64]));
    assert_eq!(code(t.gov.try_approve(&id, &1, &a)), Some(Error::UnexpectedEd25519 as u32));
}

#[test]
fn unknown_proposal_rejected() {
    let t = setup();
    let id = t.propose(0, &Action::Mint(Address::generate(&t.env), 1), "x");
    let a = t.approval(id, 1, CTX_APPROVE);
    assert_eq!(code(t.gov.try_approve(&99, &1, &a)), Some(Error::NoSuchProposal as u32));
    assert_eq!(code(t.gov.try_approve_batch(&99, &t.batch(id, &[1]))), Some(Error::NoSuchProposal as u32));
    assert_eq!(code(t.gov.try_execute(&99)), Some(Error::NoSuchProposal as u32));
    assert_eq!(code(t.gov.try_proposal(&99)), Some(Error::NoSuchProposal as u32));
}

#[test]
fn error_codes_start_at_101() {
    assert_eq!(Error::BadThreshold as u32, 101);
    assert_eq!(Error::TooManyMintsInWindow as u32, 121);
    assert_eq!(Error::EmptyBatch as u32, 122);
    assert_eq!(Error::AdminIsGovernor as u32, 124);
}

#[test]
fn operational_and_control_thresholds_are_separate() {
    let t = setup_full(std::vec![Key::new(1, false), Key::new(2, false), Key::new(3, false)], 1, 3, policy());
    let cfg = t.gov.config();
    assert_eq!((cfg.operational_threshold, cfg.control_threshold), (1, 3));
    // One approval mints; a control change needs all three.
    let to = Address::generate(&t.env);
    let id = t.propose(2, &Action::Mint(to.clone(), 5), "x");
    assert_eq!(t.gov.proposal(&id).status, Status::Executed);
    assert_eq!(t.gov.proposal(&id).threshold, 1);
    let id = t.propose(0, &Action::SetAdmin(Address::generate(&t.env)), "rotate");
    assert_eq!(t.gov.proposal(&id).threshold, 3);
    assert_eq!(t.approve(id, 1), Status::Pending);
    assert_eq!(t.approve(id, 2), Status::Approved);
    // SetSigners must keep 1 <= operational <= control <= n.
    let two = Vec::from_array(&t.env, [Key::new(4, false).signer(&t.env), Key::new(5, false).signer(&t.env)]);
    for (op, ctl) in [(0, 1), (2, 1), (1, 3)] {
        assert_eq!(t.try_propose(0, &Action::SetSigners(two.clone(), op, ctl), "x"), Some(Error::BadThreshold as u32));
    }
    let id = t.propose(0, &Action::SetSigners(two, 1, 2), "two keys");
    t.approve(id, 1);
    t.approve(id, 2);
    t.advance(2 * DAY);
    t.gov.execute(&id);
    let cfg = t.gov.config();
    assert_eq!((cfg.operational_threshold, cfg.control_threshold, cfg.epoch), (1, 2, 1));
}

#[test]
fn constructor_rejects_bad_thresholds() {
    for (op, ctl) in [(0u32, 2u32), (3, 2), (2, 4)] {
        let env = Env::default();
        let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let s = Vec::from_array(&env, [Key::new(1, false).signer(&env), Key::new(2, false).signer(&env), Key::new(3, false).signer(&env)]);
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            env.register(Governor, (asset.address(), s, op, ctl, policy()));
        }));
        assert!(r.is_err(), "{op}/{ctl} accepted");
    }
}

#[test]
fn proposer_withdraws_pending_rotation_that_removes_it() {
    let t = setup();
    let fresh = || {
        let mut v = Vec::new(&t.env);
        for s in [4u8, 5, 6] {
            v.push_back(Key::new(s, false).signer(&t.env));
        }
        v
    };
    let id = t.propose(0, &Action::SetSigners(fresh(), 2, 2), "replace everyone");
    // Another removed signer still cannot veto it...
    assert_eq!(t.cancel_code(id, 1), Some(Error::CannotVetoOwnRemoval as u32));
    // ...but its proposer may withdraw it while it is pending.
    assert_eq!(t.cancel_code(id, 0), None);
    assert_eq!(t.gov.proposal(&id).status, Status::Cancelled);
    // Once approved, a full rotation cannot be vetoed by anyone: k signers agreed to it.
    let id = t.propose(0, &Action::SetSigners(fresh(), 2, 2), "replace everyone");
    t.approve(id, 1);
    for s in 0..3 {
        assert_eq!(t.cancel_code(id, s), Some(Error::CannotVetoOwnRemoval as u32));
    }
    // A pending change that keeps signer 2 can be vetoed by it, approved or not.
    let id = t.propose(0, &Action::SetAdmin(Address::generate(&t.env)), "rotate");
    t.approve(id, 1);
    assert_eq!(t.cancel_code(id, 2), None);
}

#[test]
fn batch_of_k_approvals_executes_in_one_call() {
    let t = setup_full(std::vec![Key::new(1, false), Key::new(2, true), Key::new(3, false)], 3, 3, policy());
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to.clone(), 7), "batch");
    assert_eq!(t.gov.approve_batch(&id, &t.batch(id, &[1, 2])), Status::Executed);
    assert_eq!(t.token.balance(&to), 7);
    assert_eq!(t.gov.proposal(&id).approvals, 0b111);
    // A control change reaches its threshold in one call and waits for the timelock.
    let id = t.propose(0, &Action::SetAdmin(Address::generate(&t.env)), "rotate");
    assert_eq!(t.gov.approve_batch(&id, &t.batch(id, &[2, 1])), Status::Approved);
    assert_eq!(code(t.gov.try_execute(&id)), Some(Error::Timelocked as u32));
}

#[test]
fn batch_rejects_repeats_bad_signatures_and_empty_lists() {
    let t = setup_full(std::vec![Key::new(1, false), Key::new(2, false), Key::new(3, false)], 3, 3, policy());
    let to = Address::generate(&t.env);
    let id = t.propose(0, &Action::Mint(to.clone(), 7), "batch");
    assert_eq!(code(t.gov.try_approve_batch(&id, &t.batch(id, &[1, 1]))), Some(Error::AlreadyApproved as u32));
    assert_eq!(code(t.gov.try_approve_batch(&id, &t.batch(id, &[0, 1]))), Some(Error::AlreadyApproved as u32));
    assert_eq!(code(t.gov.try_approve_batch(&id, &Vec::new(&t.env))), Some(Error::EmptyBatch as u32));
    // Slot 2 carries key 1's signature: the whole call fails, including slot 1's good approval.
    let mut b = t.batch(id, &[1]);
    b.push_back(SignerApproval { signer: 2, approval: t.approval(id, 1, CTX_APPROVE) });
    assert!(t.gov.try_approve_batch(&id, &b).is_err());
    assert_eq!(t.gov.proposal(&id).approvals, 0b001);
    assert_eq!(t.gov.proposal(&id).status, Status::Pending);
    assert_eq!(t.token.balance(&to), 0);
}
