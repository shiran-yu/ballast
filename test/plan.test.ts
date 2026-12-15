import { describe, expect, it } from 'vitest';
import { type Authority, type HorizonAccount, assess, accountAuthority, type Report } from '../lib/report.ts';
import { migrationPlan } from '../lib/plan.ts';

const ISSUER = 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
const CONTRACT = 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L';
const acct = (weight: number, t: number | [number, number, number], f: Partial<HorizonAccount['flags']> = {}): HorizonAccount => {
  const [low, med, high] = typeof t === 'number' ? [t, t, t] : t;
  return {
    signers: [{ key: ISSUER, weight, type: 'ed25519_public_key' }],
    thresholds: { low_threshold: low, med_threshold: med, high_threshold: high },
    flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false, ...f },
  };
};
const governor: Authority = {
  kind: 'contract',
  address: CONTRACT,
  role: 'SAC admin contract',
  minKeys: 2,
  keys: [],
  quantumExposed: false,
  summary: 'Ballast Governor: 2 of 3 ML-DSA-65 signers',
  governor: { release: 'ballast-governor 0.2.0', threshold: 2, signers: 3, hybrid: 0, policy: {} },
};
const lockStep = (r: Report) => migrationPlan(r).find((s) => s.title === 'Lock the issuer account')!;

function report(a: HorizonAccount | null, deployed: boolean, admin?: Authority, adminIsIssuer?: boolean): Report {
  const x = assess(ISSUER, a, admin, adminIsIssuer);
  return {
    asset: { code: 'T', issuer: ISSUER, contract: CONTRACT },
    network: 'public',
    at: '',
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

  it('never marks a merged issuer as locked', () => {
    // Merged issuer, SAC deployed and administered by a governor: the old key can still recreate the account.
    const r = report(null, true, governor, false);
    expect(r.level).toBe('no-issuer');
    const p = migrationPlan(r);
    expect(p[0].title).not.toBe('Nothing to migrate');
    expect(lockStep(r).state).toBe('blocked');
    expect(lockStep(r).detail).toMatch(/recreate/);
    expect(p.find((s) => s.title.startsWith('Hand the SAC admin'))!.state).toBe('done');
    // Merged issuer that is still the SAC admin: set_admin waits for the account to come back.
    const own = report(null, true, accountAuthority(ISSUER, null, 'med', 'SAC admin (the issuer)'), true);
    expect(migrationPlan(own).find((s) => s.title.startsWith('Hand the SAC admin'))!.state).toBe('blocked');
  });

  it('does not call an issuer locked while its high threshold still works', () => {
    const r = report(acct(1, [10, 10, 1]), false);
    expect(lockStep(r).state).toBe('ready');
    expect(r.issuer.minKeys).toBe(1);
  });

  it('blocks the lock when only the low threshold is reachable', () => {
    const r = report(acct(1, [1, 10, 10], { auth_revocable: true }), false);
    expect(lockStep(r).state).toBe('blocked');
  });
});
