import type { ReactNode } from 'react';
import type { Level } from '../lib/report.ts';
import { short } from '../lib/governor.ts';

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
  if (code) return contractError(Number(code[1]));
  return m.split('\n')[0].slice(0, 240);
}

/** Readable text for a governor error code, as errText shows it. */
export const contractError = (n: number) => `${CONTRACT_ERRORS[n] ?? 'contract error'} (contract error #${n})`;

/** Governor error codes, mirrored from contracts/governor/src/lib.rs. */
const CONTRACT_ERRORS: Record<number, string> = {
  1: 'Threshold must be between 1 and the number of signers',
  2: 'Too many signers',
  3: 'Duplicate signer key',
  4: 'Unknown signer',
  5: 'Hybrid signer needs an Ed25519 signature too',
  6: 'Unexpected Ed25519 signature',
  7: 'No such proposal',
  8: 'Proposal is not pending',
  9: 'This signer already approved',
  10: 'Proposal expired',
  11: 'Signer set changed since this proposal was made',
  12: 'Proposal has not reached its threshold',
  13: 'Timelock has not passed yet',
  14: 'Mint would exceed the rate limit for this window',
  15: 'Mint would exceed the supply cap',
  16: 'Amount must be positive',
  17: 'Invalid policy: mint window and timelock 60 s to 1 year, proposal time to live 300 s to 1 year, limit and cap not negative',
  18: 'Memo is longer than 256 bytes',
  19: 'A signer cannot veto a change that removes or replaces it',
  20: 'Only the signer who proposed a mint, freeze or clawback can withdraw it',
  21: 'Too many mints in this window (64 at most); wait for older ones to leave the window',
};

/** Duration in the largest sensible unit. */
export function fmtDur(s: number): string {
  if (s <= 0) return 'now';
  if (s < 120) return `${s} s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
