// The README's scan numbers must match the committed snapshot; rerunning the scan without updating the text fails here.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const scan = JSON.parse(readFileSync(new URL('../public/mainnet-scan.json', import.meta.url), 'utf8'));
const s = scan.summary;
const fmt = (n: number) => n.toLocaleString('en-US');
const row = (label: string) => {
  const m = readme.match(new RegExp(`^\\| ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^|]*\\| (\\d+) \\|$`, 'm'));
  if (!m) throw new Error(`README row not found: ${label}`);
  return Number(m[1]);
};

describe('README matches mainnet-scan.json', () => {
  it('ledger range and holdings', () => {
    const range = `${fmt(scan.ledgers[0])}–${fmt(scan.ledgers[1])}`;
    expect(readme.split(range).length - 1).toBeGreaterThanOrEqual(2);
    expect(readme).toContain(`${fmt(s.holders.singleKeyMint)} holdings`);
  });

  it('headline and table counts', () => {
    expect(readme).toContain(`**${s.singleKeyMint} of the ${s.scanned} top-rated`);
    expect(row('Someone can still create supply')).toBe(s.mintable);
    expect(row('One Ed25519 key can create supply')).toBe(s.singleKeyMint);
    expect(row('At least one power can be used with classical keys alone')).toBe(s.quantumExposed);
    expect(row('Every active power rests on classical accounts only')).toBe(s.allClassical);
    expect(row('Classical multisig on the issuer')).toBe(s.levels.multisig);
    expect(row('Controlled only by a custom admin contract')).toBe(s.levels['custom-contract']);
    expect(row('Locked:')).toBe(s.levels.fixed);
    expect(row('SAC deployed')).toBe(s.sacDeployed);
    expect(row('SAC admin is a contract, not the issuer')).toBe(s.sacAdminContract);
    expect(row('... of which the admin contract exports `upgrade`')).toBe(s.adminContractsUpgradeable);
    expect(readme).toContain(`(${s.adminCodebases} distinct codebases)`);
    expect(row('Under a post-quantum governor Ballast recognises')).toBe(s.levels['pq-governed']);
  });
});
