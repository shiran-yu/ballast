import { describe, expect, it } from 'vitest';
import { checkMigration, parsePolicy } from '../lib/validate.ts';

const policy = { window: '86400', limit: '1000000', cap: '10000000', timelock: '60', ttl: '86400' };
const form = { code: 'QBOND', signers: 3, operational: 2, control: 3, policy };

describe('migration input', () => {
  it('accepts the defaults and parses the policy', () => {
    const r = checkMigration(form);
    expect(r.errors).toEqual([]);
    expect(r.policy).toEqual({
      mintWindowSecs: 86_400n,
      mintWindowLimit: 1_000_000n * 10_000_000n,
      supplyCap: 10_000_000n * 10_000_000n,
      timelockSecs: 60n,
      proposalTtlSecs: 86_400n,
    });
  });

  it('applies the contract policy bounds', () => {
    expect(checkMigration({ ...form, policy: { ...policy, timelock: '0' } }).errors).toEqual([expect.stringMatching(/^Timelock: use whole seconds from 60/)]);
    expect(checkMigration({ ...form, policy: { ...policy, timelock: '31536001' } }).errors[0]).toMatch(/1 year/);
    expect(checkMigration({ ...form, policy: { ...policy, ttl: '299' } }).errors[0]).toMatch(/^Proposal time to live: use whole seconds from 300/);
    expect(checkMigration({ ...form, policy: { ...policy, ttl: '300', timelock: '31536000' } }).errors).toEqual([]);
  });

  it('reports every bad field at once', () => {
    const r = checkMigration({ code: 'TOO-LONG-CODE', signers: 3, operational: 4, control: 3, policy: { ...policy, limit: 'abc', cap: '-1' } });
    expect(r.policy).toBeUndefined();
    expect(r.errors).toEqual([
      'Asset code: 1 to 12 letters or digits.',
      'Operational approvals: a whole number from 1 to 3.',
      expect.stringMatching(/^Limit per window: Not an amount/),
      expect.stringMatching(/^Supply cap: Not an amount/),
    ]);
    expect(checkMigration({ ...form, signers: 11 }).errors).toEqual(['Signers: a whole number from 1 to 10.']);
    expect(checkMigration({ ...form, signers: NaN }).errors).toEqual(['Signers: a whole number from 1 to 10.']);
  });

  it('keeps 1 <= operational <= control <= signers, as the contract does', () => {
    expect(checkMigration({ ...form, operational: 1, control: 1 }).errors).toEqual([]);
    expect(checkMigration({ ...form, operational: 3, control: 3 }).errors).toEqual([]);
    expect(checkMigration({ ...form, operational: 0 }).errors).toEqual(['Operational approvals: a whole number from 1 to 3.']);
    expect(checkMigration({ ...form, operational: 2, control: 1 }).errors).toEqual(['Control approvals: a whole number from 2 (the operational approvals) to 3.']);
    expect(checkMigration({ ...form, control: 4 }).errors).toEqual(['Control approvals: a whole number from 2 (the operational approvals) to 3.']);
    expect(checkMigration({ ...form, control: 2.5 }).errors).toHaveLength(1);
  });

  it('parses a policy form with field names in errors', () => {
    expect(() => parsePolicy({ ...policy, window: '59' })).toThrow(/^Mint window: /);
  });

  it('accepts 0 for the mint limit and supply cap only (an emergency pause; check_policy allows it)', () => {
    const p = parsePolicy({ ...policy, limit: '0', cap: '0.0' });
    expect(p.mintWindowLimit).toBe(0n);
    expect(p.supplyCap).toBe(0n);
    expect(checkMigration({ ...form, policy: { ...policy, limit: '0', cap: '0' } }).errors).toEqual([]);
    expect(() => parsePolicy({ ...policy, limit: '-0' })).toThrow(/^Limit per window: Not an amount/);
    expect(() => parsePolicy({ ...policy, timelock: '0' })).toThrow(/^Timelock: /);
  });
});
