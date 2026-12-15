import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Level } from '../lib/report.ts';
import { LEVELS, errText, headlineBody, policyLine } from '../web/ui.tsx';

describe('policyLine', () => {
  it('formats stroop amounts exactly and marks a paused mint', () => {
    expect(policyLine({ mintWindowLimit: '0', mintWindowSecs: '86400', supplyCap: '100000000000000', timelockSecs: '90' })).toBe(
      'mint limit 0 (minting paused) per 24 h, supply cap 10,000,000, timelock 90 s',
    );
    // i128 max: Number() / 1e7 would round this.
    expect(policyLine({ mintWindowLimit: '2500000005', mintWindowSecs: '3600', supplyCap: '170141183460469231731687303715884105727', timelockSecs: '172800' })).toBe(
      'mint limit 250.0000005 per 60 min, supply cap 17,014,118,346,046,923,173,168,730,371,588.4105727, timelock 2 d',
    );
  });
});

describe('errText', () => {
  const GOV = 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L';
  const SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
  // Shape of a simulation failure: host error, then the diagnostic event log, newest first.
  const hostError = (code: number, chain: string[]) =>
    new Error(
      [
        `HostError: Error(Contract, #${code})`,
        '',
        'Event log (newest first):',
        ...chain.map((c, i) => `   ${i}: [Diagnostic Event] contract:${c}, topics:[error, Error(Contract, #${code})], data:"x"`),
      ].join('\n'),
    );

  it('names governor errors by their 101.. codes', () => {
    expect(errText(hostError(114, [GOV]))).toBe('Mint would exceed the rate limit for this window (governor error #114, from contract CAEQ…TD2L)');
    expect(errText(new Error('HostError: Error(Contract, #122)'))).toBe('No approvals in the batch (governor error #122)');
  });

  it('names SAC errors and the contract that raised them', () => {
    // The governor re-raises the SAC's error; the oldest event is the SAC's.
    expect(errText(hostError(11, [GOV, SAC]))).toBe('The holder is frozen (balance deauthorized) (asset contract error #11, from contract CDLZ…CYSC)');
    expect(errText(hostError(13, []))).toMatch(/^The holder has no trustline for this asset \(asset contract error #13\)$/);
  });

  it('does not guess at unknown codes', () => {
    expect(errText(new Error('HostError: Error(Contract, #1)'))).toBe('Contract error #1');
    expect(errText(new Error('HostError: Error(Contract, #99)'))).toBe('Contract error #99');
  });
});

const scan = JSON.parse(readFileSync(new URL('../public/mainnet-scan.json', import.meta.url), 'utf8')) as {
  assets: { code: string; report?: { level: Level; headline: string } }[];
};

describe('headlineBody', () => {
  it('drops the verdict word the report page already shows', () => {
    expect(headlineBody('Classical multisig: 2 of 4 keys', 'multisig')).toBe('2 of 4 keys');
    expect(headlineBody('Locked: no key or contract can mint', 'fixed')).toBe('No key or contract can mint');
    expect(headlineBody('Post-quantum governed: 2-of-3 ML-DSA-65 governor', 'pq-governed')).toBe('2-of-3 ML-DSA-65 governor');
  });

  it('leaves a headline without the prefix unchanged', () => {
    expect(headlineBody('Controlled by a custom contract; review its code', 'custom-contract')).toBe('Controlled by a custom contract; review its code');
    expect(headlineBody('Locked:', 'fixed')).toBe('Locked:');
  });

  it('gives a non-empty headline without the verdict prefix for every scanned asset', () => {
    const rows = scan.assets.filter((a) => a.report);
    expect(rows.length).toBeGreaterThan(0);
    for (const a of rows) {
      const { level, headline } = a.report!;
      const body = headlineBody(headline, level);
      expect(body.length, a.code).toBeGreaterThan(0);
      expect(body.toLowerCase().startsWith(`${LEVELS[level].word.toLowerCase()}:`), a.code).toBe(false);
      if (!headline.includes(':')) expect(body, a.code).toBe(headline);
    }
  });
});
