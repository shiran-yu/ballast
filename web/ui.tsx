import type { ReactNode } from 'react';
import type { Level } from '../lib/report.ts';
import { formatAmount, short } from '../lib/governor.ts';

export const LEVELS: Record<Level, { word: string; glyph: string; tone: 'crit' | 'warn' | 'good' | 'neutral' | 'info' }> = {
  'single-key': { word: 'One key can act', glyph: '!', tone: 'crit' },
  multisig: { word: 'Classical multisig', glyph: '≈', tone: 'warn' },
  'custom-contract': { word: 'Contract admin', glyph: '?', tone: 'info' },
  'pq-governed': { word: 'Post-quantum governed', glyph: '✓', tone: 'good' },
  fixed: { word: 'Locked', glyph: '○', tone: 'neutral' },
  'no-issuer': { word: 'No issuer', glyph: '○', tone: 'neutral' },
};

export const LEVEL_ORDER: Level[] = ['single-key', 'multisig', 'custom-contract', 'pq-governed', 'fixed', 'no-issuer'];

/** Verdict word; with a headline, a multisig that is not Ed25519 only (hash-preimage or pre-authorised signers) drops "Classical". */
export const verdictWord = (level: Level, headline?: string) =>
  level === 'multisig' && headline !== undefined && !headline.startsWith(LEVELS.multisig.word) ? 'Multisig' : LEVELS[level].word;

export function Verdict({ level, headline }: { level: Level; headline?: string }) {
  const l = LEVELS[level];
  return (
    <span className={`status ${l.tone === 'info' ? 'neutral' : l.tone}`}>
      <span className="g" aria-hidden>
        {l.glyph}
      </span>
      {verdictWord(level, headline)}
    </span>
  );
}

/** Headline without the leading "<verdict word>:" that the report page already shows; unchanged if absent. */
export function headlineBody(headline: string, level: Level): string {
  const prefix = `${LEVELS[level].word}:`;
  if (!headline.toLowerCase().startsWith(prefix.toLowerCase())) return headline;
  const rest = headline.slice(prefix.length).trimStart();
  return rest ? rest[0].toUpperCase() + rest.slice(1) : headline;
}

export function Yes({ on, children }: { on: boolean; children?: ReactNode }) {
  return <span className={`status ${on ? 'warn' : 'neutral'}`}>{children ?? (on ? 'Yes' : 'No')}</span>;
}

export const shortAddr = short;

export function Addr({ a, explorer, kind }: { a: string; explorer: string; kind?: 'account' | 'contract' }) {
  const k = kind ?? (a.startsWith('C') ? 'contract' : 'account');
  return (
    <a className="mono" href={`${explorer}/${k}/${a}`} target="_blank" rel="noreferrer" title={a}>
      {shortAddr(a)}
    </a>
  );
}

export function Tx({ hash, explorer }: { hash?: string; explorer: string }) {
  if (!hash) return null;
  return (
    <a className="mono" href={`${explorer}/tx/${hash}`} target="_blank" rel="noreferrer" title={hash}>
      tx {hash.slice(0, 8)}
    </a>
  );
}

export const fmtInt = (n?: number) => (n === undefined ? '–' : n.toLocaleString('en-US'));

export function errText(e: unknown): string {
  const m = String((e as Error)?.message ?? e);
  const code = m.match(/Error\(Contract, #(\d+)\)/);
  if (code) return contractError(Number(code[1]), errorOrigin(m));
  return m.split('\n')[0].slice(0, 240);
}

/**
 * The contract that raised a contract error, when the host's event log names it. The log lists the
 * newest event first and an error is re-raised by each caller, so the last error event is where it began.
 */
export function errorOrigin(m: string): string | undefined {
  const hits = [...m.matchAll(/contract:(C[A-Z2-7]{55}), topics:\[error, Error\(Contract, #\d+\)\]/g)];
  return hits.length ? hits[hits.length - 1][1] : undefined;
}

/**
 * Readable text for a contract error code, as errText shows it. Governor codes start at 101, so a
 * lower code is the Stellar Asset Contract's own; `from` names the contract when known.
 */
export function contractError(n: number, from?: string): string {
  const where = from ? `, from contract ${short(from)}` : '';
  if (GOVERNOR_ERRORS[n]) return `${GOVERNOR_ERRORS[n]} (governor error #${n}${where})`;
  if (SAC_ERRORS[n]) return `${SAC_ERRORS[n]} (asset contract error #${n}${where})`;
  return `Contract error #${n}${where}`;
}

/** Governor error codes, mirrored from contracts/governor/src/lib.rs (v0.5.0). */
const GOVERNOR_ERRORS: Record<number, string> = {
  101: 'Thresholds must satisfy 1 ≤ operational ≤ control ≤ number of signers',
  102: 'Too many signers',
  103: 'Duplicate signer key',
  104: 'Unknown signer',
  105: 'Hybrid signer needs an Ed25519 signature too',
  106: 'Unexpected Ed25519 signature: this signer is not hybrid',
  107: 'No such proposal',
  108: 'Proposal is not pending',
  109: 'This signer already approved',
  110: 'Proposal expired',
  111: 'Signer set changed since this proposal was made',
  112: 'Proposal has not reached its threshold',
  113: 'Timelock has not passed yet',
  114: 'Mint would exceed the rate limit for this window',
  115: 'Mint would exceed the supply cap',
  116: 'Amount must be positive',
  117: 'Invalid policy: mint window and timelock 60 s to 1 year, proposal time to live 300 s to 1 year, limit and cap not negative',
  118: 'Memo is longer than 256 bytes',
  119: 'A signer cannot veto a change that removes or replaces it',
  120: 'Only the signer who proposed a mint, freeze, clawback or pause can withdraw it',
  121: 'Too many mints in this window (64 at most); wait for older ones to leave the window',
  122: 'No approvals in the batch',
  123: 'Minting is paused; an Unpause minting control change must execute first',
  124: 'The governor cannot be its own admin: the asset would have no admin that can act',
};

/**
 * The Stellar Asset Contract's own codes: ContractError in soroban-env-host 30.0.1
 * (src/builtin_contracts/contract_error.rs). 1 is reserved there and never raised.
 */
const SAC_ERRORS: Record<number, string> = {
  2: 'The asset contract does not support this operation (for example a freeze without AUTH_REVOCABLE, or a clawback from the issuer)',
  3: 'The asset contract is already initialized',
  4: 'Not authorized by the asset contract',
  5: 'Account signatures do not meet its threshold',
  6: 'Account does not exist',
  7: 'Account is not a classic account',
  8: 'Negative amount',
  9: 'Allowance is too low or invalid',
  10: 'Balance is too low, or the trustline is not clawback-enabled',
  11: 'The holder is frozen (balance deauthorized)',
  12: 'Amount overflows the balance',
  13: 'The holder has no trustline for this asset',
  14: 'Account reserve is too low',
  15: 'Account has too many subentries',
};

/** A governor policy as read by the report (stroop strings), in exact whole-token amounts. */
export function policyLine(p: Record<string, string>): string {
  const limit = BigInt(p.mintWindowLimit);
  return (
    `mint limit ${formatAmount(limit)}${limit === 0n ? ' (minting paused)' : ''} per ${fmtDur(Number(p.mintWindowSecs))}, ` +
    `supply cap ${formatAmount(BigInt(p.supplyCap))}, timelock ${fmtDur(Number(p.timelockSecs))}`
  );
}

/** Duration in the largest sensible unit. */
export function fmtDur(s: number): string {
  if (s <= 0) return 'now';
  if (s < 120) return `${s} s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
