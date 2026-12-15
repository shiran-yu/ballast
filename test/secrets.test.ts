// No Stellar secret key or signer seed may be committed, testnet or not.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
// Files git tracks; in a checkout without .git (a ZIP download), every file outside ignored folders.
const walk = (dir: string): string[] =>
  readdirSync(root + dir, { withFileTypes: true }).flatMap((e) =>
    ['node_modules', 'target', 'dist', '.ballast', 'test_snapshots', '.git'].includes(e.name) ? [] : e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`],
  );
const files = existsSync(root + '.git') || existsSync(root + '../.git')
  ? execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0')
  : walk('');
const tracked = files.filter((f) => f && !/\.(wasm|png|svg|ico|lock)$/.test(f) && !f.startsWith('test/fixtures'));

describe('committed files', () => {
  it('hold no Stellar secret key', () => {
    const hits: string[] = [];
    for (const f of tracked) {
      const text = readFileSync(root + f, 'utf8');
      for (const m of text.matchAll(/\bS[A-Z2-7]{55}\b/g)) if (StrKey.isValidEd25519SecretSeed(m[0])) hits.push(`${f}: ${m[0].slice(0, 6)}…`);
    }
    expect(hits).toEqual([]);
  });

  it('hold no scratch scripts or local paths', () => {
    expect(tracked.filter((f) => /\.tmp\./.test(f))).toEqual([]);
    const local = tracked.filter((f) => /\/home\/[a-z]|\/tmp\/claude-/.test(readFileSync(root + f, 'utf8')) && f !== 'test/secrets.test.ts');
    expect(local).toEqual([]);
  });

  it('keep the deployment record free of seeds', () => {
    const rec = readFileSync(root + 'deployments/testnet.json', 'utf8');
    expect(rec).not.toMatch(/secret|seed/i);
  });
});
