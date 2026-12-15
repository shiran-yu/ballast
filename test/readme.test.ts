// The README's scan numbers must match the committed snapshot; rerunning the scan without updating the text fails here.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Report } from '../lib/report.ts';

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
    expect(readme).toContain(`On ${scan.at.slice(0, 10)} (mainnet ledgers ${range})`);
    expect(readme).toContain(`Snapshot of ${scan.at.slice(0, 10)}, ledgers`);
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
    expect(row("... of which the admin contract's code can be replaced")).toBe(s.adminContractsUpgradeable);
    expect(readme).toContain(`${s.adminCodebases} distinct codebases)`);
    expect(row('Under a post-quantum governor Ballast recognises')).toBe(s.levels['pq-governed']);
  });

  it('freeze, clawback and multisig-with-contract counts', () => {
    // Counted from the asset rows as scripts/scan.ts does; a snapshot that already has the summary field must agree.
    const reports = scan.assets.filter((a: { report?: unknown }) => a.report).map((a: { report: Report }) => a.report) as Report[];
    const counted = {
      freezable: reports.filter((r) => r.powers.find((p) => p.id === 'freeze')?.enabled).length,
      clawbackEnabled: reports.filter((r) => r.flags.clawbackEnabled).length,
      multisigCustomAdmin: reports.filter((r) => r.level === 'multisig' && r.sac.admin?.kind === 'contract' && !r.sac.admin.governor).length,
    };
    for (const [k, v] of Object.entries(counted)) if (s[k] !== undefined) expect(s[k], k).toBe(v);
    expect(row('Someone can freeze a holder')).toBe(counted.freezable);
    expect(row('Clawback switched on for new trustlines')).toBe(counted.clawbackEnabled);
    expect(readme).toMatch(new RegExp(`^\\| Classical multisig on the issuer \\(2 or more keys\\); ${counted.multisigCustomAdmin} of them also have a custom admin contract \\| \\d+ \\|$`, 'm'));
  });

  it('states the CPU cost the contract test asserts', () => {
    const rust = readFileSync(new URL('../contracts/governor/src/test.rs', import.meta.url), 'utf8');
    expect(rust).toContain('assert!((2_500_000..3_500_000).contains(&cpu)');
    expect(readme).toContain('about 3 million CPU instructions in the SDK test');
    expect(readme).toContain('(the test asserts it stays between 2.5 and 3.5 million)');
    expect(readme).not.toMatch(/under 100 million/);
  });
});
