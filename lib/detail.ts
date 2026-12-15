// Every fact of an action that a signer decides on, addresses and keys in full, so the console can
// show exactly what a signature covers wherever someone signs or submits one.
import { StrKey } from '@stellar/stellar-sdk';
import { type Action, type Policy, type SignerPub, describe, fingerprint, formatAmount, sameSigner, toHex } from './governor.ts';

export interface Fact {
  label: string;
  value: string;
  /** The current value, when the action changes a setting and the current one is known. */
  was?: string;
  mono?: boolean;
}

/** How a proposed signer compares with the current set; `changed` keeps the ML-DSA key but not the Ed25519 one. */
export type Mark = 'added' | 'removed' | 'kept' | 'changed';

export interface SignerLine {
  /** Slot in the proposed set; absent for a removed signer. */
  index?: number;
  /** Slot in the current set, when its ML-DSA key is there. */
  was?: number;
  /** First 16 hex of sha256 of the ML-DSA-65 public key. */
  fingerprint: string;
  /** Ed25519 key in G… form, hybrid signers only. */
  ed25519?: string;
  /** The current Ed25519 key of a changed signer, or null if it had none. */
  ed25519Was?: string | null;
  /** Absent when not compared with a current set. */
  mark?: Mark;
}

export interface ActionDetail {
  /** One line, addresses shortened. */
  summary: string;
  /** The one address the action names, in full. */
  address?: string;
  facts: Fact[];
  signers?: SignerLine[];
}

export interface DetailContext {
  code?: string;
  /** The governor's current settings; SetPolicy and SetSigners are compared with them when given. */
  current?: { signers: SignerPub[]; operationalThreshold: number; controlThreshold: number; policy: Policy };
}

const UNITS: [number, string][] = [
  [86_400, 'd'],
  [3_600, 'h'],
  [60, 'min'],
];

/** Exact seconds, with a whole larger unit when there is one. */
function secs(s: bigint): string {
  const n = Number(s);
  const u = UNITS.find(([k]) => n >= k && n % k === 0);
  return `${n.toLocaleString('en-US')} s${u ? ` (${n / u[0]} ${u[1]})` : ''}`;
}

const ed = (pk?: Uint8Array) => (pk ? StrKey.encodeEd25519PublicKey(Buffer.from(pk)) : undefined);
const of = (t: number, n: number) => `${t} of ${n}`;

export function actionDetail(a: Action, ctx: DetailContext = {}): ActionDetail {
  const code = ctx.code ?? 'units';
  const cur = ctx.current;
  const amt = (n: bigint) => `${formatAmount(n)} ${code}`;
  const raw = (n: bigint) => ({ label: 'Amount, raw', value: `${n.toLocaleString('en-US')} stroops (7 decimals)` });
  const full = (label: string, value: string): Fact => ({ label, value, mono: true });
  const summary = describe(a, code);
  switch (a.kind) {
    case 'Mint':
      return { summary, address: a.to, facts: [full('Recipient', a.to), { label: 'Amount', value: amt(a.amount) }, raw(a.amount)] };
    case 'Clawback':
      return { summary, address: a.from, facts: [full('From', a.from), { label: 'Amount', value: amt(a.amount) }, raw(a.amount)] };
    case 'SetAuthorized':
      return {
        summary,
        address: a.id,
        facts: [
          full('Holder', a.id),
          { label: 'Effect', value: a.authorized ? `The holder can send and receive ${code} again.` : `The holder can no longer send or receive ${code}.` },
        ],
      };
    case 'SetAdmin':
      return {
        summary,
        address: a.admin,
        facts: [
          full('New admin', a.admin),
          { label: 'Effect', value: 'The governor stops being the asset contract admin; the new admin gets every admin power, without these signers.' },
        ],
      };
    case 'SetPolicy': {
      const paused = (n: bigint) => (n === 0n ? `${amt(n)} (minting paused)` : amt(n));
      const rows: [string, (p: Policy) => string][] = [
        ['Mint window', (p) => secs(p.mintWindowSecs)],
        ['Most minted per window', (p) => paused(p.mintWindowLimit)],
        ['Supply cap, net of clawbacks', (p) => paused(p.supplyCap)],
        ['Timelock on control changes', (p) => secs(p.timelockSecs)],
        ['Proposal time to live', (p) => secs(p.proposalTtlSecs)],
      ];
      return { summary, facts: rows.map(([label, f]) => ({ label, value: f(a.policy), ...(cur && { was: f(cur.policy) }) })) };
    }
    case 'SetSigners': {
      const n = a.signers.length;
      const facts: Fact[] = [
        { label: 'Operational approvals', value: of(a.operationalThreshold, n), ...(cur && { was: of(cur.operationalThreshold, cur.signers.length) }) },
        { label: 'Control approvals', value: of(a.controlThreshold, n), ...(cur && { was: of(cur.controlThreshold, cur.signers.length) }) },
      ];
      const signers: SignerLine[] = a.signers.map((s, index) => {
        const line: SignerLine = { index, fingerprint: fingerprint(s.mlDsaPk), ed25519: ed(s.ed25519Pk) };
        if (!cur) return line;
        const was = cur.signers.findIndex((c) => toHex(c.mlDsaPk) === toHex(s.mlDsaPk));
        if (was < 0) return { ...line, mark: 'added' };
        if (sameSigner(cur.signers[was], s)) return { ...line, was, mark: 'kept' };
        return { ...line, was, ed25519Was: ed(cur.signers[was].ed25519Pk) ?? null, mark: 'changed' };
      });
      cur?.signers.forEach((c, was) => {
        if (!a.signers.some((s) => toHex(s.mlDsaPk) === toHex(c.mlDsaPk)))
          signers.push({ was, fingerprint: fingerprint(c.mlDsaPk), ed25519: ed(c.ed25519Pk), mark: 'removed' });
      });
      return { summary, facts, signers };
    }
    case 'PauseMinting':
      return {
        summary,
        facts: [
          { label: 'Effect', value: `Every mint of ${code} fails until an Unpause minting change executes. Freeze and clawback still work.` },
          { label: 'Approvals', value: 'Operational threshold; takes effect on the approval that meets it, with no timelock and no veto.' },
        ],
      };
    case 'UnpauseMinting':
      return {
        summary,
        facts: [
          { label: 'Effect', value: `Mints of ${code} work again, within the mint limit and supply cap.` },
          { label: 'Approvals', value: 'Control threshold, then the timelock; any signer can veto it until it executes.' },
        ],
      };
  }
}
