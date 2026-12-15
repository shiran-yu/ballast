// Browser key store for the testnet demo. Signer seeds live in localStorage so a judge can
// come back to the console; this is a testnet convenience, never a custody design.
import { Keypair } from '@stellar/stellar-sdk';
import type { Chain } from '../lib/net.ts';
import { type SignerKey, type SignerPub, fingerprint, fromHex, signerFromSeed, toHex } from '../lib/governor.ts';

const FEE = 'ballast.testnet.feePayer';
const GOVS = 'ballast.testnet.governors';

export interface GovMeta {
  id: string;
  code: string;
  issuer: string;
  holder?: string;
  holderSecret?: string;
  seeds: string[]; // hex, signer slots at creation; resolved by public key, never by index
  keys?: Record<string, string>; // ML-DSA key fingerprint -> seed hex, incl. keys of pending rotations
  createdAt: string;
}

export function loadGovs(): Record<string, GovMeta> {
  try {
    return JSON.parse(localStorage.getItem(GOVS) ?? '{}');
  } catch {
    return {};
  }
}

export function saveGov(m: GovMeta) {
  const all = loadGovs();
  all[m.id] = m;
  localStorage.setItem(GOVS, JSON.stringify(all));
}

const derived = new Map<string, SignerKey>();

/** Derive (and cache) the key for a hex seed; ML-DSA keygen is the slow part. */
function keyOf(hex: string, hybrid: boolean): SignerKey {
  const k = `${hex}:${hybrid}`;
  let v = derived.get(k);
  if (!v) derived.set(k, (v = signerFromSeed(fromHex(hex), hybrid)));
  return v;
}

/** Every seed this browser holds for a governor, by ML-DSA key fingerprint. */
function seedsByFingerprint(m: GovMeta | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const hex of m?.seeds ?? []) if (hex) out.set(fingerprint(keyOf(hex, false).mlDsaPk), hex);
  for (const [fp, hex] of Object.entries(m?.keys ?? {})) out.set(fp, hex);
  return out;
}

/**
 * Signer keys held here, by slot of the given (current) signer list. Slots are resolved by public
 * key, so they stay right after a SetSigners proposal executes and reorders the list.
 */
export function heldKeys(m: GovMeta | undefined, signers: SignerPub[]): (SignerKey | undefined)[] {
  const pool = seedsByFingerprint(m);
  return signers.map((s) => {
    const hex = pool.get(fingerprint(s.mlDsaPk));
    return hex ? keyOf(hex, !!s.ed25519Pk) : undefined;
  });
}

/** Keep a seed for a governor, keyed by its public key; never replaces another signer's seed. */
export function rememberSeed(gov: string, seed: Uint8Array) {
  const m: GovMeta = loadGovs()[gov] ?? { id: gov, code: 'ASSET', issuer: '', seeds: [], createdAt: new Date().toISOString() };
  const hex = toHex(seed);
  m.keys = { ...m.keys, [fingerprint(keyOf(hex, false).mlDsaPk)]: hex };
  saveGov(m);
}

/** A testnet account that only pays fees. It holds no authority over any asset. */
export async function feePayer(chain: Chain): Promise<Keypair> {
  let s = localStorage.getItem(FEE);
  const kp = s ? Keypair.fromSecret(s) : Keypair.random();
  if (!s) localStorage.setItem(FEE, kp.secret());
  try {
    await chain.server.getAccount(kp.publicKey());
  } catch {
    await chain.fund(kp.publicKey());
  }
  return kp;
}
