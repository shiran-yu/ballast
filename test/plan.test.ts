import { describe, expect, it } from 'vitest';
import { type Authority, type HorizonAccount, assess, accountAuthority, type Report } from '../lib/report.ts';
import { migrationPlan } from '../lib/plan.ts';

const ISSUER = 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
const CONTRACT = 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L';
const acct = (weight: number, t: number, f: Partial<HorizonAccount['flags']> = {}): HorizonAccount => ({
  signers: [{ key: ISSUER, weight, type: 'ed25519_public_key' }],
  thresholds: { low_threshold: t, med_threshold: t, high_threshold: t },
  flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false, ...f },
});

function report(a: HorizonAccount, deployed: boolean, admin?: Authority, adminIsIssuer?: boolean): Report {
  const x = assess(ISSUER, a, admin, adminIsIssuer);
  return {
    asset: { code: 'T', issuer: ISSUER, contract: CONTRACT },
    network: 'public',
    at: '',
    issuer: accountAuthority(ISSUER, a, 'med', 'issuer account'),
    sac: { deployed, admin, adminIsIssuer },
    evidence: [],
    ...x,
  };
}

describe('migrationPlan', () => {
  it('walks a single-key issuer through every step', () => {
    const p = migrationPlan(report(acct(1, 0, { auth_revocable: true, auth_clawback_enabled: true }), false));
    expect(p.map((s) => s.state)).toEqual(['ready', 'ready', 'ready', 'ready', 'ready']);
    expect(p[2].signer).toMatch(/one Ed25519 key/);
  });

  it('warns about flags before the lock and blocks when they are immutable', () => {
    expect(migrationPlan(report(acct(1, 0), false))[0].state).toBe('note');
    expect(migrationPlan(report(acct(1, 0, { auth_immutable: true }), false))[0].state).toBe('blocked');
  });

  it('defers set_admin to a contract admin', () => {
    const admin: Authority = { kind: 'contract', address: CONTRACT, role: 'SAC admin contract', minKeys: 1, keys: [], quantumExposed: false, summary: 'custom contract' };
    const p = migrationPlan(report(acct(1, 0, { auth_revocable: true, auth_clawback_enabled: true }), true, admin, false));
    const s = p.find((x) => x.title.startsWith('Hand the SAC admin'))!;
    expect(s.state).toBe('note');
    expect(s.signer).toMatch(/contract/);
  });

  it('has nothing to do for a locked asset', () => {
    expect(migrationPlan(report(acct(0, 1), false))[0].title).toBe('Nothing to migrate');
  });
});
