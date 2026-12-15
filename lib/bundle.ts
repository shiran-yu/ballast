// Signed approval bundles: one signer's approve or cancel signature as copy-paste text, so
// signers on different devices cooperate without sharing seeds. Any account can submit one.
import { sha256 } from '@noble/hashes/sha2.js';
import type { BundleKind, GovConfig, GovProposal, Shown } from './client.ts';
import { type Approval, type SignerPub, CTX_APPROVE, CTX_CANCEL, TIMELOCKED, fromHex, payloadDigest, sameSigner, toHex, verifyLocal } from './governor.ts';

export const BUNDLE_PREFIX = 'ballast1.';

export interface Bundle {
  v: 1;
  /** Stellar network id: hex sha256 of the network passphrase. */
  net: string;
  gov: string;
  /** Proposal number, decimal. */
  id: string;
  epoch: number;
  /** Hex sha256 of the signed payload. */
  digest: string;
  signer: number;
  kind: BundleKind;
  ml_dsa_sig: string;
  ed25519_sig?: string;
}

/** What a bundle is checked against: this network, this governor, the proposal as read from the chain. */
export interface BundleContext {
  networkPassphrase: string;
  governor: string;
  proposal: Shown;
  signers: SignerPub[];
}

export const networkId = (passphrase: string) => toHex(sha256(new TextEncoder().encode(passphrase)));

export function makeBundle(
  ctx: Omit<BundleContext, 'proposal' | 'signers'>,
  shown: Shown,
  signer: number,
  kind: BundleKind,
  digest: Uint8Array,
  a: Approval,
): Bundle {
  const b: Bundle = {
    v: 1,
    net: networkId(ctx.networkPassphrase),
    gov: ctx.governor,
    id: shown.id.toString(),
    epoch: shown.epoch,
    digest: toHex(digest),
    signer,
    kind,
    ml_dsa_sig: toHex(a.mlDsaSig),
  };
  if (a.ed25519Sig) b.ed25519_sig = toHex(a.ed25519Sig);
  return b;
}

const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s: string) => atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));

export function encodeBundle(b: Bundle): string {
  return BUNDLE_PREFIX + b64url(JSON.stringify(b));
}

/** Parse pasted text; errors are worded for the UI. */
export function decodeBundle(text: string): Bundle {
  const t = text.replace(/\s+/g, '');
  if (!t.startsWith(BUNDLE_PREFIX)) throw new Error(`Not an approval bundle: it should start with "${BUNDLE_PREFIX}".`);
  let b: Bundle;
  try {
    b = JSON.parse(unb64url(t.slice(BUNDLE_PREFIX.length)));
  } catch {
    throw new Error('The bundle is damaged: copy it again in full.');
  }
  const hex = (v: unknown) => typeof v === 'string' && /^([0-9a-f]{2})+$/.test(v);
  const ok =
    b?.v === 1 &&
    hex(b.net) &&
    typeof b.gov === 'string' &&
    typeof b.id === 'string' &&
    /^\d+$/.test(b.id) &&
    Number.isInteger(b.epoch) &&
    hex(b.digest) &&
    Number.isInteger(b.signer) &&
    b.signer >= 0 &&
    (b.kind === 'approve' || b.kind === 'cancel') &&
    hex(b.ml_dsa_sig) &&
    (b.ed25519_sig === undefined || hex(b.ed25519_sig));
  if (!ok) throw new Error('The bundle is damaged or from an unknown version: copy it again in full.');
  return b;
}

/** Pasted text holding one or more bundles, one per prefix; whitespace anywhere is ignored. */
export function splitBundles(text: string): string[] {
  const t = text.replace(/\s+/g, '');
  return t ? t.split(/(?=ballast1\.)/) : [];
}

/** Same network and governor; checked before the proposal is read. */
export function checkTarget(b: Bundle, ctx: Pick<BundleContext, 'networkPassphrase' | 'governor'>): void {
  const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
  if (b.net !== networkId(ctx.networkPassphrase)) throw new Error('This bundle was signed for another network.');
  if (b.gov !== ctx.governor) throw new Error(`This bundle is for governor ${short(b.gov)}, not this one.`);
}

/**
 * Check a bundle against the proposal read from the chain: same network, governor, proposal and
 * epoch, a digest equal to the locally computed one, and a signature that verifies against the
 * signer's public key. Returns the approval to submit.
 */
export function checkBundle(b: Bundle, ctx: BundleContext): { approval: Approval; digest: Uint8Array } {
  checkTarget(b, ctx);
  const p = ctx.proposal;
  if (BigInt(b.id) !== p.id) throw new Error(`This bundle signs proposal #${b.id}, not #${p.id}.`);
  if (b.epoch !== p.epoch) throw new Error(`This bundle was signed for signer epoch ${b.epoch}; proposal #${p.id} is in epoch ${p.epoch}.`);
  const local = payloadDigest({ networkPassphrase: ctx.networkPassphrase, governor: ctx.governor, epoch: p.epoch, proposal: p.id, action: p.action, memo: p.memo });
  if (b.digest !== toHex(local)) throw new Error(`The bundle's digest does not match proposal #${p.id} as read from the chain: it signs something else.`);
  const pub = ctx.signers[b.signer];
  if (!pub) throw new Error(`Signer ${b.signer} is not in this governor's signer set.`);
  const approval: Approval = { mlDsaSig: fromHex(b.ml_dsa_sig) };
  if (b.ed25519_sig) approval.ed25519Sig = fromHex(b.ed25519_sig);
  let good = false;
  try {
    good = verifyLocal(pub, local, b.kind === 'approve' ? CTX_APPROVE : CTX_CANCEL, approval);
  } catch {
    good = false;
  }
  if (!good) throw new Error(`The signature does not verify against signer ${b.signer}'s public key.`);
  return { approval, digest: local };
}

/**
 * Why governor v0.5.0 would refuse these checked bundles at ledger time `now`, or undefined. Approvals:
 * the proposal must be pending, in the current epoch, not expired, and not yet approved by the signer;
 * approvals that complete a mint fail while minting is paused.
 * Cancels: the proposer withdraws while pending; otherwise only a control change can be vetoed, by a
 * signer the change keeps whole (ML-DSA and Ed25519 keys). The contract has no expiry check on cancel.
 */
export function submitBlocker(
  bs: Bundle[],
  p: GovProposal,
  cfg: Pick<GovConfig, 'epoch' | 'signers'> & { mintPaused?: boolean },
  now: number,
): string | undefined {
  const b = bs[0];
  if (p.epoch !== cfg.epoch) return `Proposal #${p.id} is stale: the signer set changed after it was made.`;
  if (b.kind === 'approve') {
    if (p.status !== 'Pending') return `Proposal #${p.id} is ${p.status.toLowerCase()}, so it takes no more approvals.`;
    if (now > p.expiresAt)
      return `Proposal #${p.id} expired at ${new Date(p.expiresAt * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC (ledger time); the contract refuses approvals after that.`;
    const already = bs.find((x) => p.approvals.includes(x.signer));
    if (already) return `Signer ${already.signer} has already approved #${p.id}.`;
    if (cfg.mintPaused && p.action.kind === 'Mint' && p.approvals.length + bs.length >= p.threshold)
      return `Minting is paused: these approvals would complete mint #${p.id}, which the contract refuses until an Unpause minting change executes.`;
    return undefined;
  }
  if (p.status !== 'Pending' && p.status !== 'Approved') return `Proposal #${p.id} is ${p.status.toLowerCase()}, so there is nothing to cancel.`;
  if (p.status === 'Pending' && b.signer === p.proposer) return undefined;
  if (!TIMELOCKED.includes(p.action.kind))
    return `Only signer ${p.proposer}, who proposed #${p.id}, can withdraw it, and only while it is pending: a mint, freeze or clawback has no veto.`;
  const s = cfg.signers[b.signer];
  if (p.action.kind === 'SetSigners' && s && !p.action.signers.some((n) => sameSigner(n, s)))
    return `Signer ${b.signer} cannot veto #${p.id}: the change removes or replaces it.${p.status === 'Pending' ? ` Only signer ${p.proposer}, who proposed it, can withdraw it.` : ''}`;
  return undefined;
}
