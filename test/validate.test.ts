import { describe, expect, it } from 'vitest';
import { checkMigration, parsePolicy } from '../lib/validate.ts';

const policy = { window: '86400', limit: '1000000', cap: '10000000', timelock: '60', ttl: '86400' };
const form = { code: 'QBOND', signers: 3, threshold: 2, policy };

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
    const r = checkMigration({ code: 'TOO-LONG-CODE', signers: 3, threshold: 4, policy: { ...policy, limit: 'abc', cap: '0' } });
    expect(r.policy).toBeUndefined();
    expect(r.errors).toEqual([
      'Asset code: 1 to 12 letters or digits.',
      'Approvals needed: a whole number from 1 to 3.',
      expect.stringMatching(/^Limit per window: Not an amount/),
      expect.stringMatching(/^Supply cap: Amount must be greater than 0/),
    ]);
    expect(checkMigration({ ...form, signers: 11 }).errors).toEqual(['Signers: a whole number from 1 to 10.']);
    expect(checkMigration({ ...form, signers: NaN }).errors).toEqual(['Signers: a whole number from 1 to 10.']);
  });

  it('parses a policy form with field names in errors', () => {
    expect(() => parsePolicy({ ...policy, window: '59' })).toThrow(/^Mint window: /);
  });
});
