// Client-side model of the Ballast Governor: ScVal encoders that match the contract's
// `#[contracttype]` layout, the signed digest, and ML-DSA-65 / Ed25519 signing.
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Address, hash, xdr } from '@stellar/stellar-sdk';

/** The proposer's own signature (governor v0.5.0); older governors took CTX_APPROVE in `propose`. */
export const CTX_PROPOSE = new TextEncoder().encode('ballast:propose:v1');
export const CTX_APPROVE = new TextEncoder().encode('ballast:approve:v1');
export const CTX_CANCEL = new TextEncoder().encode('ballast:cancel:v1');

export type Action =
  | { kind: 'Mint'; to: string; amount: bigint }
  | { kind: 'Clawback'; from: string; amount: bigint }
  | { kind: 'SetAuthorized'; id: string; authorized: boolean }
  | { kind: 'SetAdmin'; admin: string }
  | { kind: 'SetPolicy'; policy: Policy }
  | { kind: 'SetSigners'; signers: SignerPub[]; operationalThreshold: number; controlThreshold: number }
  | { kind: 'PauseMinting' }
  | { kind: 'UnpauseMinting' };

export interface Policy {
  mintWindowSecs: bigint;
  mintWindowLimit: bigint;
  supplyCap: bigint;
  timelockSecs: bigint;
  proposalTtlSecs: bigint;
}

export interface SignerPub {
  mlDsaPk: Uint8Array; // 1952 bytes
  ed25519Pk?: Uint8Array; // 32 bytes, hybrid signers only
}

export interface SignerKey extends SignerPub {
  seed: Uint8Array; // 32-byte FIPS 204 KeyGen seed; the only secret to back up
  mlDsaSk: Uint8Array;
  ed25519Sk?: Uint8Array;
}

export interface Approval {
  mlDsaSig: Uint8Array; // 3309 bytes
  ed25519Sig?: Uint8Array; // 64 bytes
}

/** Control changes: timelocked, and approved against the control threshold. */
export const TIMELOCKED: Action['kind'][] = ['SetAdmin', 'SetPolicy', 'SetSigners', 'UnpauseMinting'];

/** Approvals an action needs under the given thresholds (governor v0.5.0). */
export const thresholdFor = (kind: Action['kind'], t: { operationalThreshold: number; controlThreshold: number }) =>
  TIMELOCKED.includes(kind) ? t.controlThreshold : t.operationalThreshold;

/** Derive a signer from a 32-byte seed. Hybrid signers get an Ed25519 key from sha256("ed25519" || seed). */
export function signerFromSeed(seed: Uint8Array, hybrid = false): SignerKey {
  if (seed.length !== 32) throw new Error('seed must be 32 bytes');
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  const key: SignerKey = { seed, mlDsaPk: publicKey, mlDsaSk: secretKey };
  if (hybrid) {
    const edSeed = sha256(concat(new TextEncoder().encode('ed25519'), seed));
    key.ed25519Sk = edSeed;
    key.ed25519Pk = ed25519.getPublicKey(edSeed);
  }
  return key;
}

export function newSigner(hybrid = false): SignerKey {
  return signerFromSeed(crypto.getRandomValues(new Uint8Array(32)), hybrid);
}

/** Whole-signer equality (ML-DSA and Ed25519 keys), as the contract compares signers when it guards a veto. */
export const sameSigner = (a: SignerPub, b: SignerPub) =>
  toHex(a.mlDsaPk) === toHex(b.mlDsaPk) && toHex(a.ed25519Pk ?? new Uint8Array()) === toHex(b.ed25519Pk ?? new Uint8Array());

/** Short fingerprint of a signer's ML-DSA public key, for display. */
export function fingerprint(pk: Uint8Array): string {
  return toHex(sha256(pk)).slice(0, 16);
}

export function sign(key: SignerKey, digest: Uint8Array, ctx: Uint8Array): Approval {
  const mlDsaSig = ml_dsa65.sign(digest, key.mlDsaSk, { context: ctx });
  const a: Approval = { mlDsaSig };
  if (key.ed25519Sk) a.ed25519Sig = ed25519.sign(concat(ctx, digest), key.ed25519Sk);
  return a;
}

export function verifyLocal(pub: SignerPub, digest: Uint8Array, ctx: Uint8Array, a: Approval): boolean {
  if (!ml_dsa65.verify(a.mlDsaSig, digest, pub.mlDsaPk, { context: ctx })) return false;
  if (pub.ed25519Pk) return !!a.ed25519Sig && ed25519.verify(a.ed25519Sig, concat(ctx, digest), pub.ed25519Pk);
  return !a.ed25519Sig;
}

// ---- ScVal encoders (must mirror soroban-sdk contracttype encoding) ----

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const u32 = (n: number) => xdr.ScVal.scvU32(n);
const u64 = (n: bigint) => xdr.ScVal.scvU64(xdr.Uint64.fromString(n.toString()));
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));
const addr = (a: string) => new Address(a).toScVal();
const str = (s: string) => xdr.ScVal.scvString(s);
const opt = (v?: xdr.ScVal) => v ?? xdr.ScVal.scvVoid();

export function i128(n: bigint): xdr.ScVal {
  // Without this check the XDR layer throws a bare Int64 range error.
  if (n > I128_MAX || n < -I128_MAX - 1n) throw new Error('Amount is outside the i128 range the contract accepts.');
  const lo = n & 0xffffffffffffffffn;
  const hi = n >> 64n;
  return xdr.ScVal.scvI128(
    new xdr.Int128Parts({ hi: xdr.Int64.fromString(hi.toString()), lo: xdr.Uint64.fromString(lo.toString()) }),
  );
}

/** A struct is a map keyed by field-name symbols in sorted order. */
function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const keys = Object.keys(fields).sort();
  return xdr.ScVal.scvMap(keys.map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] })));
}

const variant = (name: string, ...vals: xdr.ScVal[]) => xdr.ScVal.scvVec([sym(name), ...vals]);

export function policyVal(p: Policy): xdr.ScVal {
  return struct({
    mint_window_secs: u64(p.mintWindowSecs),
    mint_window_limit: i128(p.mintWindowLimit),
    supply_cap: i128(p.supplyCap),
    timelock_secs: u64(p.timelockSecs),
    proposal_ttl_secs: u64(p.proposalTtlSecs),
  });
}

export function signerVal(s: SignerPub): xdr.ScVal {
  return struct({
    ml_dsa_pk: bytes(s.mlDsaPk),
    ed25519_pk: opt(s.ed25519Pk && bytes(s.ed25519Pk)),
  });
}

export function signersVal(s: SignerPub[]): xdr.ScVal {
  return xdr.ScVal.scvVec(s.map(signerVal));
}

export function actionVal(a: Action): xdr.ScVal {
  switch (a.kind) {
    case 'Mint':
      return variant('Mint', addr(a.to), i128(a.amount));
    case 'Clawback':
      return variant('Clawback', addr(a.from), i128(a.amount));
    case 'SetAuthorized':
      return variant('SetAuthorized', addr(a.id), xdr.ScVal.scvBool(a.authorized));
    case 'SetAdmin':
      return variant('SetAdmin', addr(a.admin));
    case 'SetPolicy':
      return variant('SetPolicy', policyVal(a.policy));
    case 'SetSigners':
      return variant('SetSigners', signersVal(a.signers), u32(a.operationalThreshold), u32(a.controlThreshold));
    case 'PauseMinting':
    case 'UnpauseMinting':
      return variant(a.kind);
  }
}

export function approvalVal(a: Approval): xdr.ScVal {
  return struct({
    ml_dsa_sig: bytes(a.mlDsaSig),
    ed25519_sig: opt(a.ed25519Sig && bytes(a.ed25519Sig)),
  });
}

/** `Vec<SignerApproval>`, the argument of `approve_batch`. */
export function signerApprovalsVal(list: { signer: number; approval: Approval }[]): xdr.ScVal {
  return xdr.ScVal.scvVec(list.map((x) => struct({ signer: u32(x.signer), approval: approvalVal(x.approval) })));
}

/** sha256(XDR(SignedPayload)), computed locally so a signer never trusts an RPC for what it signs. */
export function payloadDigest(p: {
  networkPassphrase: string;
  /** sha256(passphrase) by default; tests pass the raw network id. */
  networkId?: Uint8Array;
  governor: string;
  epoch: number;
  proposal: bigint;
  action: Action;
  memo: string;
}): Uint8Array {
  const val = struct({
    network: bytes(p.networkId ?? hash(Buffer.from(p.networkPassphrase))),
    governor: addr(p.governor),
    epoch: u32(p.epoch),
    proposal: u64(p.proposal),
    action: actionVal(p.action),
    memo: str(p.memo),
  });
  return sha256(val.toXDR());
}

export function describe(a: Action, code = 'units'): string {
  const amt = (n: bigint) => `${formatAmount(n)} ${code}`;
  switch (a.kind) {
    case 'Mint':
      return `Mint ${amt(a.amount)} to ${short(a.to)}`;
    case 'Clawback':
      return `Claw back ${amt(a.amount)} from ${short(a.from)}`;
    case 'SetAuthorized':
      return `${a.authorized ? 'Unfreeze' : 'Freeze'} ${short(a.id)}`;
    case 'SetAdmin':
      return `Hand asset admin to ${short(a.admin)}`;
    case 'SetPolicy':
      return `Change policy: ${formatAmount(a.policy.mintWindowLimit)} per ${a.policy.mintWindowSecs}s, cap ${formatAmount(a.policy.supplyCap)}, timelock ${a.policy.timelockSecs}s, TTL ${a.policy.proposalTtlSecs}s`;
    case 'SetSigners':
      return `Replace signers: ${a.operationalThreshold}-of-${a.signers.length} operational, ${a.controlThreshold}-of-${a.signers.length} control`;
    case 'PauseMinting':
      return 'Pause minting';
    case 'UnpauseMinting':
      return 'Unpause minting';
  }
}

/** Stroops (7 decimals) to a display string. */
export function formatAmount(n: bigint): string {
  const neg = n < 0n;
  const v = neg ? -n : n;
  const whole = v / 10_000_000n;
  const frac = (v % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole.toLocaleString('en-US')}${frac ? '.' + frac : ''}`;
}

/** Largest i128, the contract's amount type, in stroops. */
export const I128_MAX = 2n ** 127n - 1n;

/** Positive amount with at most 7 decimals, in stroops; errors are worded for the UI. */
export function parseAmount(s: string): bigint {
  const m = s.trim().replace(/,/g, '').match(/^(\d+)(?:\.(\d+))?$/);
  if (!m) throw new Error(`Not an amount: "${s.trim()}". Use digits, at most 7 decimals.`);
  if ((m[2] ?? '').length > 7) throw new Error(`Amounts have at most 7 decimals: "${s.trim()}".`);
  const v = BigInt(m[1]) * 10_000_000n + BigInt((m[2] ?? '').padEnd(7, '0'));
  if (v <= 0n) throw new Error('Amount must be greater than 0.');
  if (v > I128_MAX) throw new Error(`Amount is too large: the most the contract accepts is ${formatAmount(I128_MAX)}.`);
  return v;
}

export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export function fromHex(h: string): Uint8Array {
  const s = h.trim().replace(/^0x/, '');
  if (!/^([0-9a-fA-F]{2})*$/.test(s)) throw new Error('bad hex');
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
}
