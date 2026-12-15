// Browser key store for the testnet demo. Signer seeds live in localStorage so a judge can
// come back to the console; this is a testnet convenience, never a custody design.
import { Keypair } from '@stellar/stellar-sdk';
import type { Chain } from '../lib/net.ts';
import { type SignerKey, fromHex, signerFromSeed, toHex } from '../lib/governor.ts';

const FEE = 'ballast.testnet.feePayer';
const GOVS = 'ballast.testnet.governors';

export interface GovMeta {
  id: string;
  code: string;
  issuer: string;
  holder?: string;
  holderSecret?: string;
  seeds: string[]; // hex, index = signer slot (empty string when not held here)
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

/** Signer keys held in this browser for a governor, by slot. */
export function heldKeys(m: GovMeta | undefined, hybridSlots: boolean[]): (SignerKey | undefined)[] {
  return hybridSlots.map((hy, i) => (m?.seeds[i] ? signerFromSeed(fromHex(m.seeds[i]), hy) : undefined));
}

export function rememberSeed(gov: string, slot: number, seed: Uint8Array, meta?: Partial<GovMeta>) {
  const m: GovMeta = loadGovs()[gov] ?? { id: gov, code: 'ASSET', issuer: '', seeds: [], createdAt: new Date().toISOString(), ...meta };
  while (m.seeds.length <= slot) m.seeds.push('');
  m.seeds[slot] = toHex(seed);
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
