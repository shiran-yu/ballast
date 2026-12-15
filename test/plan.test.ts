import { describe, expect, it } from 'vitest';
import { AuthClawbackEnabledFlag, AuthRevocableFlag, type Operation, StrKey, type Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import { type Authority, type HorizonAccount, assess, accountAuthority, type Report } from '../lib/report.ts';
import { classicXdr, cliCommands, labLink, migrationPlan } from '../lib/plan.ts';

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
    exists: true,
    ...x,
  };
}

const PUBLIC = 'Public Global Stellar Network ; September 2015';
const custom: Authority = { kind: 'contract', address: CONTRACT, role: 'SAC admin contract', minKeys: 1, keys: [], quantumExposed: false, summary: 'custom contract' };
const signer = (key: string, weight: number, type = 'ed25519_public_key') => ({ key, weight, type }) as HorizonAccount['signers'][number];
const OTHER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3));
const PRE = StrKey.encodePreAuthTx(Buffer.alloc(32, 7));

describe('migrationPlan on a locked issuer', () => {
  it('marks the flags decision done once the issuer is locked', () => {
    // Locked issuer whose SAC admin is a custom contract: something is left to migrate, but the flags are final.
    const r = report(acct(0, 1), true, custom, false);
    const flags = migrationPlan(r).find((s) => s.id === 'flags')!;
    expect(flags.state).toBe('done');
    expect(flags.prepare).toBeUndefined();
  });

  it('warns that the lock freezes home_domain and the other account options', () => {
    expect(lockStep(report(acct(1, 0), false)).detail).toMatch(/home_domain/);
  });

  it('blocks the lock when only a pre-authorised transaction reaches the high threshold', () => {
    const a = acct(0, 1);
    a.signers.push(signer(PRE, 1, 'preauth_tx'));
    const r = report(a, false);
    expect(r.level).not.toBe('fixed');
    expect(lockStep(r).state).toBe('blocked');
    expect(lockStep(r).detail).toMatch(/pre-authorised transaction/);
  });
});

describe('unsigned transactions for the classic steps', () => {
  const NOW = Date.UTC(2026, 11, 15, 12);

  it('builds the lock from the issuer: remove every other signer, then master weight 0, no signatures', () => {
    const a = acct(1, [0, 1, 2]);
    a.signers.push(signer(OTHER, 1), signer(PRE, 1, 'preauth_tx'));
    const r = report(a, false);
    const env = classicXdr(r, 'lock', '1000', NOW);
    const tx = TransactionBuilder.fromXDR(env, PUBLIC) as Transaction;
    expect(tx.source).toBe(ISSUER);
    expect(tx.sequence).toBe('1001');
    expect(tx.signatures).toHaveLength(0);
    expect(tx.fee).toBe(String(1000 * tx.operations.length));
    expect(tx.timeBounds).toEqual({ minTime: '0', maxTime: String(NOW / 1000 + 3600) });
    const ops = tx.operations as Operation.SetOptions[];
    expect(ops.map((o) => o.type)).toEqual(['setOptions', 'setOptions', 'setOptions']);
    expect((ops[0].signer as { ed25519PublicKey: string }).ed25519PublicKey).toBe(OTHER);
    expect(ops[0].signer!.weight).toBe(0);
    expect(StrKey.encodePreAuthTx((ops[1].signer as { preAuthTx: Buffer }).preAuthTx)).toBe(PRE);
    expect(ops[2].masterWeight).toBe(0);
    expect(ops.every((o) => !o.source)).toBe(true);
  });

  it('sets only the missing flags', () => {
    const both = TransactionBuilder.fromXDR(classicXdr(report(acct(1, 0), false), 'flags', '5', NOW), PUBLIC) as Transaction;
    expect((both.operations[0] as Operation.SetOptions).setFlags).toBe(AuthRevocableFlag | AuthClawbackEnabledFlag);
    expect(both.signatures).toHaveLength(0);
    const one = TransactionBuilder.fromXDR(classicXdr(report(acct(1, 0, { auth_revocable: true }), false), 'flags', '5', NOW), PUBLIC) as Transaction;
    expect((one.operations[0] as Operation.SetOptions).setFlags).toBe(AuthClawbackEnabledFlag);
  });

  it('uses the network the report was read from', () => {
    const r = { ...report(acct(1, 0), false), network: 'testnet' };
    expect(() => TransactionBuilder.fromXDR(classicXdr(r, 'lock', '1', NOW), 'Test SDF Network ; September 2015')).not.toThrow();
    expect(labLink('AAAA+/==', PUBLIC)).toBe(
      'https://lab.stellar.org/transaction/cli-sign?xdr=AAAA%2B%2F%3D%3D&networkPassphrase=Public%20Global%20Stellar%20Network%20%3B%20September%202015',
    );
  });

  it('offers the classic steps as XDR and the Soroban steps as CLI commands', () => {
    const r = report(acct(1, 0), true, accountAuthority(ISSUER, acct(1, 0), 'med', 'SAC admin (the issuer)'), true);
    const p = migrationPlan(r);
    expect(Object.fromEntries(p.map((s) => [s.id, s.prepare]))).toEqual({ flags: 'xdr', sac: undefined, governor: 'cli', set_admin: 'cli', check: 'cli', lock: 'xdr' });
    const setAdmin = cliCommands(r, 'set_admin').join('\n');
    expect(setAdmin).toContain(`--id ${CONTRACT}`);
    expect(setAdmin).toContain(`--source-account ${ISSUER}`);
    expect(setAdmin).toContain(`--network-passphrase "${PUBLIC}"`);
    expect(setAdmin).toContain('-- set_admin --new_admin <GOVERNOR_ID>');
    expect(cliCommands(report(acct(1, 0), false), 'sac').join('\n')).toContain(`--asset T:${ISSUER}`);
    expect(cliCommands(r, 'governor').join('\n')).toContain(`--asset ${CONTRACT}`);
  });
});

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
