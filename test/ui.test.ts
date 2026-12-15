import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Level } from '../lib/report.ts';
import { LEVELS, headlineBody } from '../web/ui.tsx';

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
