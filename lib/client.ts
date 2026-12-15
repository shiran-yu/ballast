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
  actionVal,
  approvalVal,
  payloadDigest,
  sign,
  toHex,
} from './governor.ts';

export type Status = 'Pending' | 'Approved' | 'Executed' | 'Cancelled';

export interface GovConfig {
  asset: string;
  signers: SignerPub[];
  threshold: number;
  policy: Policy;
  epoch: number;
  nextId: bigint;
}

export interface GovProposal {
  id: bigint;
  action: Action;
  memo: string;
  epoch: number;
  createdAt: number;
  approvals: number[]; // signer indices
  approvedAt: number;
  /** Signer index that opened it (only the proposer can withdraw a pending mint, freeze or clawback); -1 on a v0.2.0 governor. */
  proposer: number;
  /** Earliest execution time, fixed at approval (0 while pending). */
  executeAfter: number;
  /** Last moment to approve (pending) or execute (approved). */
  expiresAt: number;
  status: Status;
}

/** The part of a proposal a signer reviews and signs. */
export type Shown = Pick<GovProposal, 'id' | 'epoch' | 'action' | 'memo'>;

export type BundleKind = 'approve' | 'cancel';

export interface MintState {
  windowStart: number;
  mintedInWindow: bigint;
  netIssued: bigint;
}

const u64 = (n: bigint) => xdr.ScVal.scvU64(xdr.Uint64.fromString(n.toString()));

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
      return { kind, signers: (f[0] as RawSigner[]).map(decodeSigner), threshold: Number(f[1]) };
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
      threshold: Number(c.threshold),
      policy: decodePolicy(c.policy),
      epoch: Number(c.epoch),
      nextId: BigInt(c.next_id),
    };
  }

  async mintState(): Promise<MintState> {
    const m = scValToNative(await this.chain.view(this.id, 'mint_state'));
    return { windowStart: Number(m.window_start), mintedInWindow: BigInt(m.minted_in_window), netIssued: BigInt(m.net_issued) };
  }

  async isAdmin(): Promise<boolean> {
    return scValToNative(await this.chain.view(this.id, 'is_admin')) as boolean;
  }

  /** `policy` fills in the bounds of a v0.2.0 governor, which did not store them on the proposal. */
  async proposal(id: bigint, policy?: Policy): Promise<GovProposal> {
    const p = scValToNative(await this.chain.view(this.id, 'proposal', [u64(id)]));
    const approvals: number[] = [];
    for (let i = 0; i < 32; i++) if ((Number(p.approvals) >>> i) & 1) approvals.push(i);
    const status = (p.status as string[])[0] as Status;
    const approvedAt = Number(p.approved_at);
    const legacyAfter = approvedAt ? approvedAt + Number(policy?.timelockSecs ?? 0n) : 0;
    const ttl = Number(policy?.proposalTtlSecs ?? 0n);
    return {
      id,
      action: decodeAction(p.action),
      memo: p.memo,
      epoch: Number(p.epoch),
      createdAt: Number(p.created_at),
      approvals,
      approvedAt,
      proposer: p.proposer === undefined ? -1 : Number(p.proposer),
      executeAfter: p.execute_after === undefined ? legacyAfter : Number(p.execute_after),
      expiresAt: p.expires_at === undefined ? (status === 'Pending' ? Number(p.created_at) : legacyAfter) + ttl : Number(p.expires_at),
      status,
    };
  }

  /** The most recent `n` proposals, newest first. */
  async proposals(n = 20): Promise<GovProposal[]> {
    const { nextId, policy } = await this.config();
    const ids: bigint[] = [];
    for (let i = nextId - 1n; i >= 0n && ids.length < n; i--) ids.push(i);
    return Promise.all(ids.map((i) => this.proposal(i, policy)));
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
    const a = sign(key, d, CTX_APPROVE);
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
