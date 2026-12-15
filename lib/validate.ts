// Form validation shared by the migration wizard and the console, mirroring the contract's
// check_policy and check_signers so bad input fails before any transaction.
import { StrKey } from '@stellar/stellar-sdk';
import { type Policy, type SignerPub, fromHex, parseAmount, toHex } from './governor.ts';

/** Policy bounds of governor v0.5.0 (contracts/governor/src/lib.rs, check_policy). */
export const MIN_WINDOW_SECS = 60n;
export const MIN_TIMELOCK_SECS = 60n;
export const MIN_TTL_SECS = 300n;
export const MAX_DURATION_SECS = 365n * 86_400n;
/** MAX_SIGNERS in contracts/governor/src/lib.rs. */
export const MAX_SIGNERS = 10;

/** Prefix a parse error with the field it came from. */
export function field<T>(label: string, f: () => T): T {
  try {
    return f();
  } catch (e) {
    throw new Error(`${label}: ${(e as Error).message}`);
  }
}

/** Whole seconds between `min` and one year. */
export function parseSecs(s: string, min: bigint): bigint {
  const t = s.trim().replace(/,/g, '');
  if (!/^\d+$/.test(t) || BigInt(t) < min || BigInt(t) > MAX_DURATION_SECS)
    throw new Error(`use whole seconds from ${min} to ${MAX_DURATION_SECS.toLocaleString('en-US')} (1 year).`);
  return BigInt(t);
}

export interface PolicyForm {
  window: string;
  limit: string;
  cap: string;
  timelock: string;
  ttl: string;
}

/** A mint limit or supply cap: an amount, or 0 to pause minting (check_policy only rejects negatives). */
const parseLimit = (s: string) => (/^0+(\.0*)?$/.test(s.trim().replace(/,/g, '')) ? 0n : parseAmount(s));

export function parsePolicy(f: PolicyForm): Policy {
  return {
    mintWindowSecs: field('Mint window', () => parseSecs(f.window, MIN_WINDOW_SECS)),
    mintWindowLimit: field('Limit per window', () => parseLimit(f.limit)),
    supplyCap: field('Supply cap', () => parseLimit(f.cap)),
    timelockSecs: field('Timelock', () => parseSecs(f.timelock, MIN_TIMELOCK_SECS)),
    proposalTtlSecs: field('Proposal time to live', () => parseSecs(f.ttl, MIN_TTL_SECS)),
  };
}

/** ML-DSA-65 public key size (FIPS 204). */
export const ML_DSA_65_PK_BYTES = 1952;

/**
 * A signer added by public key only, as a signer on another device sends it: ML-DSA-65 key in hex,
 * and for a hybrid signer its Ed25519 key in G… form. Duplicates are refused as check_signers does;
 * `replacing` is the slot the key goes into, which is not compared, so a slot can keep its ML-DSA key
 * and gain or change its Ed25519 key.
 */
export function parseSignerPub(mlDsaHex: string, ed25519: string, list: SignerPub[], replacing = -1): SignerPub {
  const h = mlDsaHex.replace(/\s+/g, '').replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]*$/.test(h) || h.length % 2) throw new Error('ML-DSA-65 public key: hex digits only, two per byte.');
  const mlDsaPk = fromHex(h);
  if (mlDsaPk.length !== ML_DSA_65_PK_BYTES)
    throw new Error(`ML-DSA-65 public key: ${ML_DSA_65_PK_BYTES} bytes (${ML_DSA_65_PK_BYTES * 2} hex characters) expected; this is ${mlDsaPk.length} bytes.`);
  const pub: SignerPub = { mlDsaPk };
  const g = ed25519.trim();
  if (g) {
    if (!StrKey.isValidEd25519PublicKey(g)) throw new Error('Ed25519 key: a G… public key of 56 characters, or leave it empty for an ML-DSA-only signer.');
    pub.ed25519Pk = new Uint8Array(StrKey.decodeEd25519PublicKey(g));
  }
  const dup = list.findIndex((s, i) => i !== replacing && toHex(s.mlDsaPk) === toHex(mlDsaPk));
  if (dup >= 0) throw new Error(`This ML-DSA-65 key is already signer ${dup} in the list.`);
  const edDup = pub.ed25519Pk ? list.findIndex((s, i) => i !== replacing && s.ed25519Pk && toHex(s.ed25519Pk) === toHex(pub.ed25519Pk!)) : -1;
  if (edDup >= 0) throw new Error(`This Ed25519 key is already used by signer ${edDup} in the list.`);
  return pub;
}

const VALID_FORM: PolicyForm = { window: '60', limit: '1', cap: '1', timelock: '60', ttl: '300' };

export interface MigrationForm {
  code: string;
  signers: number;
  /** Approvals for mint, freeze and clawback. */
  operational: number;
  /** Approvals for admin, policy and signer changes. */
  control: number;
  policy: PolicyForm;
}

/** The contract's rule 1 <= operational <= control <= n (check_signers); `n` must already be valid. */
export function checkThresholds(n: number, operational: number, control: number): string[] {
  if (!Number.isInteger(operational) || operational < 1 || operational > n) return [`Operational approvals: a whole number from 1 to ${n}.`];
  if (!Number.isInteger(control) || control < operational || control > n)
    return [`Control approvals: a whole number from ${operational} (the operational approvals) to ${n}.`];
  return [];
}

/** A warning when control changes need every signer, or undefined. */
export function controlWarning(n: number, control: number): string | undefined {
  if (control < n) return undefined;
  return n === 1
    ? 'One signer: if its key is lost, no control change (admin, policy, signers, unpause) can ever pass again.'
    : `Control needs all ${n} signers: one lost key blocks every control change (admin, policy, signers, unpause), including the rotation that would replace it. ${n - 1} of ${n} keeps one key in reserve.`;
}

/** Every problem with the wizard's input, or the parsed policy when there are none. */
export function checkMigration(f: MigrationForm): { errors: string[]; policy?: Policy } {
  const errors: string[] = [];
  if (!/^[A-Za-z0-9]{1,12}$/.test(f.code)) errors.push('Asset code: 1 to 12 letters or digits.');
  const n = f.signers;
  if (!Number.isInteger(n) || n < 1 || n > MAX_SIGNERS) errors.push(`Signers: a whole number from 1 to ${MAX_SIGNERS}.`);
  else errors.push(...checkThresholds(n, f.operational, f.control));
  // Parse each policy field on its own so every bad one is reported at once.
  for (const k of Object.keys(f.policy) as (keyof PolicyForm)[]) {
    try {
      parsePolicy({ ...VALID_FORM, [k]: f.policy[k] });
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return errors.length ? { errors } : { errors, policy: parsePolicy(f.policy) };
}
