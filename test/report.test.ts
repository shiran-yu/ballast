import { describe, expect, it } from 'vitest';
import { type Authority, type HorizonAccount, accountAuthority, assess, minSigners } from '../lib/report.ts';

const ISSUER = 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
const flags = (o: Partial<HorizonAccount['flags']> = {}) => ({
  auth_required: false,
  auth_revocable: false,
  auth_immutable: false,
  auth_clawback_enabled: false,
  ...o,
});
const ed = (key: string, weight: number) => ({ key, weight, type: 'ed25519_public_key' as const });
const acct = (signers: ReturnType<typeof ed>[], t: [number, number, number], f = flags()): HorizonAccount => ({
  signers,
  thresholds: { low_threshold: t[0], med_threshold: t[1], high_threshold: t[2] },
  flags: f,
});
const governor: Authority = {
  kind: 'contract',
  address: 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L',
  role: 'SAC admin contract',
  minKeys: 2,
  keys: [],
  quantumExposed: false,
  summary: 'Ballast Governor: 2 of 3 ML-DSA-65 signers',
  governor: { release: 'ballast-governor 0.1.0', threshold: 2, signers: 3, hybrid: 0, policy: {} },
};

describe('minSigners', () => {
  it('needs weight >= 1 even at threshold 0', () => {
    expect(minSigners([{ weight: 1 }], 0)).toBe(1);
    expect(minSigners([{ weight: 0 }], 0)).toBe(0);
  });
  it('takes the heaviest keys first', () => {
    expect(minSigners([{ weight: 1 }, { weight: 5 }, { weight: 2 }], 6)).toBe(2);
  });
  it('returns 0 when the threshold is out of reach', () => {
    expect(minSigners([{ weight: 1 }, { weight: 1 }], 3)).toBe(0);
  });
});

describe('accountAuthority', () => {
  it('describes a lone master key', () => {
    const a = accountAuthority(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0]), 'med', 'issuer account');
    expect(a.minKeys).toBe(1);
    expect(a.summary).toBe('one Ed25519 key');
    expect(a.quantumExposed).toBe(true);
  });
  it('treats master weight 0 as locked', () => {
    const a = accountAuthority(ISSUER, acct([ed(ISSUER, 0)], [1, 1, 1]), 'med', 'issuer account');
    expect(a.minKeys).toBe(0);
    expect(a.quantumExposed).toBe(false);
  });
  it('counts k of n', () => {
    const a = accountAuthority(ISSUER, acct([ed('A', 1), ed('B', 1), ed('C', 1), ed('D', 1)], [2, 2, 2]), 'med', 'issuer account');
    expect(a.summary).toBe('2 of 4 keys');
  });
});

describe('assess', () => {
  it('flags a single-key issuer', () => {
    const r = assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0], flags({ auth_revocable: true })), undefined, undefined);
    expect(r.level).toBe('single-key');
    expect(r.powers.find((p) => p.id === 'freeze')!.enabled).toBe(true);
    expect(r.powers.find((p) => p.id === 'clawback')!.enabled).toBe(false);
    expect(r.quantumExposed).toBe(true);
  });

  it('calls a locked issuer without a contract admin fixed', () => {
    const r = assess(ISSUER, acct([ed(ISSUER, 0)], [1, 1, 1]), undefined, undefined);
    expect(r.level).toBe('fixed');
    expect(r.powers.every((p) => !p.enabled)).toBe(true);
  });

  it('recognises a locked issuer governed by Ballast', () => {
    const r = assess(ISSUER, acct([ed(ISSUER, 0)], [1, 1, 1], flags({ auth_revocable: true, auth_clawback_enabled: true })), governor, false);
    expect(r.level).toBe('pq-governed');
    expect(r.quantumExposed).toBe(false);
    expect(r.powers.every((p) => p.enabled && p.holders.length === 1 && p.holders[0].governor)).toBe(true);
    expect(r.powers[0].note).toMatch(/issuer key is locked/);
  });

  it('does not call it governed while the issuer key still works', () => {
    const r = assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0]), governor, false);
    expect(r.level).toBe('single-key');
    expect(r.powers[0].holders).toHaveLength(2);
  });

  it('reports a missing issuer', () => {
    expect(assess(ISSUER, null, undefined, undefined).level).toBe('no-issuer');
  });
});
