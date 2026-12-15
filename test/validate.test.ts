import { describe, expect, it } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk';
import { checkMigration, checkThresholds, controlWarning, parsePolicy, parseSignerPub } from '../lib/validate.ts';
import { signerFromSeed, toHex } from '../lib/governor.ts';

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

describe('a signer added by public key', () => {
  const k = signerFromSeed(new Uint8Array(32).fill(4), true);
  const g = StrKey.encodeEd25519PublicKey(Buffer.from(k.ed25519Pk!));
  const other = signerFromSeed(new Uint8Array(32).fill(5));

  it('parses an ML-DSA-65 key, with or without an Ed25519 G… key', () => {
    expect(parseSignerPub(`0x${toHex(k.mlDsaPk)}\n`, '', [other])).toEqual({ mlDsaPk: k.mlDsaPk });
    expect(parseSignerPub(toHex(k.mlDsaPk).toUpperCase(), ` ${g} `, [other])).toEqual({ mlDsaPk: k.mlDsaPk, ed25519Pk: k.ed25519Pk });
  });

  it('rejects a wrong length, bad hex, a bad G… key and duplicates', () => {
    expect(() => parseSignerPub(toHex(k.mlDsaPk).slice(2), '', [])).toThrow('ML-DSA-65 public key: 1952 bytes (3904 hex characters) expected; this is 1951 bytes.');
    expect(() => parseSignerPub('zz', '', [])).toThrow(/^ML-DSA-65 public key: hex digits only/);
    expect(() => parseSignerPub(toHex(k.mlDsaPk), 'GABC', [])).toThrow(/^Ed25519 key: a G… public key/);
    expect(() => parseSignerPub(toHex(other.mlDsaPk), '', [other])).toThrow('This ML-DSA-65 key is already signer 0 in the list.');
    expect(() => parseSignerPub(toHex(k.mlDsaPk), g, [other, { mlDsaPk: other.mlDsaPk.slice().reverse(), ed25519Pk: k.ed25519Pk }])).toThrow(
      'This Ed25519 key is already used by signer 1 in the list.',
    );
  });

  it('lets a slot keep its ML-DSA-65 key and gain an Ed25519 key, comparing only the other slots', () => {
    const plain = { mlDsaPk: k.mlDsaPk };
    expect(parseSignerPub(toHex(k.mlDsaPk), g, [other, plain], 1)).toEqual({ mlDsaPk: k.mlDsaPk, ed25519Pk: k.ed25519Pk });
    expect(() => parseSignerPub(toHex(k.mlDsaPk), g, [other, plain], 0)).toThrow('This ML-DSA-65 key is already signer 1 in the list.');
  });
});

describe('control threshold warning', () => {
  it('warns only when control changes need every signer', () => {
    expect(controlWarning(4, 3)).toBeUndefined();
    expect(controlWarning(3, 3)).toMatch(/^Control needs all 3 signers: one lost key blocks every control change/);
    expect(controlWarning(1, 1)).toMatch(/^One signer/);
  });

  it('defaults of the deploy template leave one key in reserve', () => {
    expect(checkThresholds(4, 2, 3)).toEqual([]);
    expect(controlWarning(4, 3)).toBeUndefined();
  });
});
