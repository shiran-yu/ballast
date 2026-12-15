// Governor client: read state, and propose / approve / execute / cancel with locally computed digests.
import { Address, Keypair, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { Chain, Sent } from './net.ts';
import {
  type Action,
  type Approval,
  type Policy,
  type SignerKey,
  type SignerPub,
  CTX_APPROVE,
  CTX_CANCEL,
  CTX_PROPOSE,
  TIMELOCKED,
  actionVal,
  approvalVal,
  payloadDigest,
  sign,
  signerApprovalsVal,
  thresholdFor,
  toHex,
} from './governor.ts';
import { type Bundle, checkBundle } from './bundle.ts';

export type Status = 'Pending' | 'Approved' | 'Executed' | 'Cancelled';

export interface GovConfig {
  asset: string;
  signers: SignerPub[];
  /** Approvals for Mint, Clawback, SetAuthorized and PauseMinting. */
  operationalThreshold: number;
  /** Approvals for SetAdmin, SetPolicy, SetSigners and UnpauseMinting; equal to the operational one on a v0.3.0 governor. */
  controlThreshold: number;
  policy: Policy;
  epoch: number;
  nextId: bigint;
  /** Set by PauseMinting (v0.5.0); false on older governors, which have no pause. */
  mintPaused: boolean;
}

export interface GovProposal {
  id: bigint;
  action: Action;
  memo: string;
  epoch: number;
  createdAt: number;
  approvals: number[]; // signer indices
  /** Approvals it needs, fixed at creation; derived from the config on governors older than v0.4.0. */
  threshold: number;
  approvedAt: number;
  /** Signer index that opened it (it may withdraw the proposal while pending); -1 on a v0.2.0 governor. */
  proposer: number;
  /** Earliest execution time, fixed at approval (0 while pending). */
  executeAfter: number;
  /** Last moment to approve (pending) or execute (approved). */
  expiresAt: number;
  status: Status;
}

/** A row of `proposals()`: a proposal, or the id of one that could not be read. */
export type ProposalRow = GovProposal | { id: bigint; missing: string };

/** The part of a proposal a signer reviews and signs. */
export type Shown = Pick<GovProposal, 'id' | 'epoch' | 'action' | 'memo'>;

export type BundleKind = 'approve' | 'cancel';

export interface MintState {
  windowStart: number;
  mintedInWindow: bigint;
  netIssued: bigint;
}

const u64 = (n: bigint) => xdr.ScVal.scvU64(xdr.Uint64.fromString(n.toString()));
const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split('\n')[0];

/** Pending or approved, in the current signer epoch and not past its deadline: the contract still acts on it. */
export const isOpen = (p: GovProposal, epoch: number, now: number) =>
  (p.status === 'Pending' || p.status === 'Approved') && p.epoch === epoch && now <= p.expiresAt;

/** An open control change (admin, policy, signers, unpause): what a hostile majority would want to hide. */
export const isOpenControl = (p: GovProposal, epoch: number, now: number) => isOpen(p, epoch, now) && TIMELOCKED.includes(p.action.kind);

/** Decode an Action from its native (scValToNative) form. */
export function decodeAction(v: unknown[]): Action {
  const [kind, ...f] = v as [string, ...unknown[]];
  switch (kind) {
    case 'Mint':
      return { kind, to: f[0] as string, amount: BigInt(f[1] as bigint) };
    case 'Clawback':
      return { kind, from: f[0] as string, amount: BigInt(f[1] as bigint) };
    case 'SetAuthorized':
      return { kind, id: f[0] as string, authorized: f[1] as boolean };
    case 'SetAdmin':
      return { kind, admin: f[0] as string };
    case 'SetPolicy':
      return { kind, policy: decodePolicy(f[0] as Record<string, bigint>) };
    case 'SetSigners':
      // v0.3.0 and older carry one threshold; it then applies to both kinds of action.
      return { kind, signers: (f[0] as RawSigner[]).map(decodeSigner), operationalThreshold: Number(f[1]), controlThreshold: Number(f[2] ?? f[1]) };
    case 'PauseMinting':
    case 'UnpauseMinting':
      return { kind };
    default:
      throw new Error(`unknown action ${kind}`);
  }
}

interface RawSigner {
  ml_dsa_pk: Uint8Array;
  ed25519_pk?: Uint8Array | null;
}

const decodeSigner = (s: RawSigner): SignerPub => ({
  mlDsaPk: new Uint8Array(s.ml_dsa_pk),
  ed25519Pk: s.ed25519_pk ? new Uint8Array(s.ed25519_pk) : undefined,
});

const decodePolicy = (p: Record<string, bigint>): Policy => ({
  mintWindowSecs: BigInt(p.mint_window_secs),
  mintWindowLimit: BigInt(p.mint_window_limit),
  supplyCap: BigInt(p.supply_cap),
  timelockSecs: BigInt(p.timelock_secs),
  proposalTtlSecs: BigInt(p.proposal_ttl_secs),
});

export class GovernorClient {
  constructor(
    readonly chain: Chain,
    readonly id: string,
  ) {}

  async config(): Promise<GovConfig> {
    const c = scValToNative(await this.chain.view(this.id, 'config'));
    return {
      asset: c.asset,
      signers: (c.signers as RawSigner[]).map(decodeSigner),
      // v0.3.0 and older have one `threshold` for every action.
      operationalThreshold: Number(c.operational_threshold ?? c.threshold),
      controlThreshold: Number(c.control_threshold ?? c.threshold),
      policy: decodePolicy(c.policy),
      epoch: Number(c.epoch),
      nextId: BigInt(c.next_id),
      mintPaused: c.mint_paused === true,
    };
  }

  async mintState(): Promise<MintState> {
    const m = scValToNative(await this.chain.view(this.id, 'mint_state'));
    return { windowStart: Number(m.window_start), mintedInWindow: BigInt(m.minted_in_window), netIssued: BigInt(m.net_issued) };
  }

  async isAdmin(): Promise<boolean> {
    return scValToNative(await this.chain.view(this.id, 'is_admin')) as boolean;
  }

  /**
   * `cfg` fills in what older governors did not store on the proposal: the bounds (v0.2.0) and the
   * threshold (v0.3.0 and older).
   */
  async proposal(id: bigint, cfg?: Pick<GovConfig, 'policy' | 'operationalThreshold' | 'controlThreshold'>): Promise<GovProposal> {
    const policy = cfg?.policy;
    const p = scValToNative(await this.chain.view(this.id, 'proposal', [u64(id)]));
    const approvals: number[] = [];
    for (let i = 0; i < 32; i++) if ((Number(p.approvals) >>> i) & 1) approvals.push(i);
    const status = (p.status as string[])[0] as Status;
    const approvedAt = Number(p.approved_at);
    const legacyAfter = approvedAt ? approvedAt + Number(policy?.timelockSecs ?? 0n) : 0;
    const ttl = Number(policy?.proposalTtlSecs ?? 0n);
    const action = decodeAction(p.action);
    return {
      id,
      action,
      memo: p.memo,
      epoch: Number(p.epoch),
      createdAt: Number(p.created_at),
      approvals,
      threshold: p.threshold !== undefined ? Number(p.threshold) : cfg ? thresholdFor(action.kind, cfg) : 0,
      approvedAt,
      proposer: p.proposer === undefined ? -1 : Number(p.proposer),
      executeAfter: p.execute_after === undefined ? legacyAfter : Number(p.execute_after),
      expiresAt: p.expires_at === undefined ? (status === 'Pending' ? Number(p.created_at) : legacyAfter) + ttl : Number(p.expires_at),
      status,
    };
  }

  /**
   * Up to `n` proposals, newest first, from id `from` down (default: the newest). One that cannot be read
   * (archived, missing, or a failed RPC call) comes back as `{ id, missing }` so the others still show;
   * throws only when none can be read.
   */
  async proposals(n = 20, cfg?: GovConfig, from?: bigint): Promise<ProposalRow[]> {
    const c = cfg ?? (await this.config());
    const ids: bigint[] = [];
    for (let i = from !== undefined && from < c.nextId ? from : c.nextId - 1n; i >= 0n && ids.length < n; i--) ids.push(i);
    const got = await Promise.allSettled(ids.map((i) => this.proposal(i, c)));
    if (got.length && got.every((r) => r.status === 'rejected')) throw (got[0] as PromiseRejectedResult).reason;
    return got.map((r, k) => (r.status === 'fulfilled' ? r.value : { id: ids[k], missing: firstLine(r.reason) }));
  }

  /**
   * Read proposals `ids` in the order given, at most `limit` RPC calls at a time. A proposal in `cache`
   * for which `reuse` holds is not read again; every proposal read goes into `cache`. One that cannot
   * be read comes back as `{ id, missing }`.
   */
  async readMany(
    ids: bigint[],
    cfg: GovConfig,
    opts: { limit?: number; cache?: Map<bigint, GovProposal>; reuse?: (p: GovProposal) => boolean } = {},
  ): Promise<ProposalRow[]> {
    const { limit = 6, cache, reuse = () => false } = opts;
    const out: ProposalRow[] = new Array(ids.length);
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const k = next++;
        const hit = cache?.get(ids[k]);
        if (hit && reuse(hit)) {
          out[k] = hit;
          continue;
        }
        try {
          out[k] = await this.proposal(ids[k], cfg);
          cache?.set(ids[k], out[k] as GovProposal);
        } catch (e) {
          out[k] = { id: ids[k], missing: firstLine(e) };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, ids.length) }, worker));
    return out;
  }

  /**
   * Every open control change, found by reading all proposal ids 0..nextId-1, `limit` at a time, so
   * spam cannot push one out of view. With a `cache` kept between calls, only open control changes and
   * new ids are read again: an operational action never becomes a control change, and a proposal that
   * is no longer open never reopens. `unreadable` lists ids that could not be read.
   */
  async openControlChanges(cfg: GovConfig, now: number, cache = new Map<bigint, GovProposal>(), limit = 6): Promise<{ open: GovProposal[]; unreadable: bigint[] }> {
    const ids = Array.from({ length: Number(cfg.nextId) }, (_, i) => BigInt(i));
    const rows = await this.readMany(ids, cfg, { limit, cache, reuse: (p) => !isOpenControl(p, cfg.epoch, now) });
    const open: GovProposal[] = [];
    const unreadable: bigint[] = [];
    for (const r of rows) {
      if ('missing' in r) unreadable.push(r.id);
      else if (isOpenControl(r, cfg.epoch, now)) open.push(r);
    }
    return { open, unreadable };
  }

  digest(cfgEpoch: number, id: bigint, action: Action, memo: string): Uint8Array {
    return payloadDigest({ networkPassphrase: this.chain.net.passphrase, governor: this.id, epoch: cfgEpoch, proposal: id, action, memo });
  }

  /** Cross-check the locally computed digest against the contract's own `digest()`. */
  async checkDigest(id: bigint, action: Action, memo: string, local: Uint8Array): Promise<void> {
    const onchain = scValToNative(
      await this.chain.view(this.id, 'digest', [u64(id), actionVal(action), xdr.ScVal.scvString(memo)]),
    ) as Uint8Array;
    if (toHex(new Uint8Array(onchain)) !== toHex(local)) throw new Error('digest mismatch: refusing to sign');
  }

  async propose(feePayer: Keypair, signerIndex: number, key: SignerKey, action: Action, memo: string): Promise<Sent & { id: bigint }> {
    const cfg = await this.config();
    const id = cfg.nextId;
    const d = this.digest(cfg.epoch, id, action, memo);
    await this.checkDigest(id, action, memo, d);
    const a = sign(key, d, CTX_PROPOSE);
    const r = await this.chain.invoke(feePayer, this.id, 'propose', [
      xdr.ScVal.scvU32(signerIndex),
      actionVal(action),
      xdr.ScVal.scvString(memo),
      approvalVal(a),
    ]);
    return { ...r, id: BigInt(scValToNative(r.returnValue!)) };
  }

  /**
   * Sign exactly the proposal the signer was shown: the digest is computed locally from `shown`
   * and never from a fresh RPC read, then cross-checked against the contract's `digest()`.
   */
  async signShown(shown: Shown, kind: BundleKind, key: SignerKey): Promise<{ digest: Uint8Array; approval: Approval }> {
    const d = this.digest(shown.epoch, shown.id, shown.action, shown.memo);
    await this.checkDigest(shown.id, shown.action, shown.memo, d);
    return { digest: d, approval: sign(key, d, kind === 'approve' ? CTX_APPROVE : CTX_CANCEL) };
  }

  async approve(feePayer: Keypair, shown: Shown, signerIndex: number, key: SignerKey): Promise<Sent & { status: Status }> {
    const { approval } = await this.signShown(shown, 'approve', key);
    return this.submitApproval(feePayer, shown.id, signerIndex, approval);
  }

  async cancel(feePayer: Keypair, shown: Shown, signerIndex: number, key: SignerKey): Promise<Sent> {
    const { approval } = await this.signShown(shown, 'cancel', key);
    return this.submitCancel(feePayer, shown.id, signerIndex, approval);
  }

  /** Submit an approval signed elsewhere; any account can pay the fee. */
  async submitApproval(feePayer: Keypair, id: bigint, signerIndex: number, a: Approval): Promise<Sent & { status: Status }> {
    const r = await this.chain.invoke(feePayer, this.id, 'approve', [u64(id), xdr.ScVal.scvU32(signerIndex), approvalVal(a)]);
    return { ...r, status: (scValToNative(r.returnValue!) as string[])[0] as Status };
  }

  /**
   * Submit several signers' approval bundles for `shown` in one `approve_batch` transaction. Each is
   * checked as a single bundle is (network, governor, proposal, epoch, digest, signature) before sending.
   */
  async approveBatch(feePayer: Keypair, shown: Shown, bundles: Bundle[]): Promise<Sent & { status: Status }> {
    if (!bundles.length) throw new Error('No approval bundles to submit.');
    const { signers } = await this.config();
    const ctx = { networkPassphrase: this.chain.net.passphrase, governor: this.id, proposal: shown, signers };
    const seen = new Set<number>();
    const list = bundles.map((b) => {
      if (b.kind !== 'approve') throw new Error(`Signer ${b.signer}'s bundle is a cancellation; only approvals can be submitted together.`);
      if (seen.has(b.signer)) throw new Error(`Two bundles come from signer ${b.signer}; each signer approves once.`);
      seen.add(b.signer);
      return { signer: b.signer, approval: checkBundle(b, ctx).approval };
    });
    const r = await this.chain.invoke(feePayer, this.id, 'approve_batch', [u64(shown.id), signerApprovalsVal(list)]);
    return { ...r, status: (scValToNative(r.returnValue!) as string[])[0] as Status };
  }

  async submitCancel(feePayer: Keypair, id: bigint, signerIndex: number, a: Approval): Promise<Sent> {
    return this.chain.invoke(feePayer, this.id, 'cancel', [u64(id), xdr.ScVal.scvU32(signerIndex), approvalVal(a)]);
  }

  async execute(feePayer: Keypair, id: bigint): Promise<Sent> {
    return this.chain.invoke(feePayer, this.id, 'execute', [u64(id)]);
  }

  /** Index of `key` in the signer set, or -1. */
  static indexOf(cfg: GovConfig, key: SignerPub): number {
    const pk = toHex(key.mlDsaPk);
    return cfg.signers.findIndex((s) => toHex(s.mlDsaPk) === pk);
  }

  static addressOk(a: string): boolean {
    try {
      new Address(a);
      return true;
    } catch {
      return false;
    }
  }
}
