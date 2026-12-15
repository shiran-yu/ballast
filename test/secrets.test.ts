// No Stellar secret key or signer seed may be committed, testnet or not.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter((f) => f && !/\.(wasm|png|svg|ico|lock)$/.test(f) && !f.startsWith('test/fixtures'));

describe('committed files', () => {
  it('hold no Stellar secret key', () => {
    const hits: string[] = [];
    for (const f of tracked) {
      const text = readFileSync(root + f, 'utf8');
      for (const m of text.matchAll(/\bS[A-Z2-7]{55}\b/g)) if (StrKey.isValidEd25519SecretSeed(m[0])) hits.push(`${f}: ${m[0].slice(0, 6)}…`);
    }
    expect(hits).toEqual([]);
  });

  it('keep the deployment record free of seeds', () => {
    const rec = readFileSync(root + 'deployments/testnet.json', 'utf8');
    expect(rec).not.toMatch(/secret|seed/i);
  });
});
