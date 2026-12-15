import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { xdr } from '@stellar/stellar-sdk';
import {
  type Action,
  CTX_APPROVE,
  I128_MAX,
  CTX_CANCEL,
  CTX_PROPOSE,
  TIMELOCKED,
  actionVal,
  describe as describeAction,
  formatAmount,
  parseAmount,
  payloadDigest,
  sign,
  signerApprovalsVal,
  signerFromSeed,
  fromHex,
  toHex,
  verifyLocal,
} from '../lib/governor.ts';
import { decodeAction } from '../lib/client.ts';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { readFileSync } from 'node:fs';
import { scValToNative } from '@stellar/stellar-sdk';

// Shared with contracts/governor/src/test.rs (digest_matches_typescript_client).
const FIXTURE_GOV = 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L';
const FIXTURE_TO = 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
const FIXTURE_DIGEST = '6d8ef1da6b78cffa796ee39c942dbe51535e23753815b73a6fab322f0e011289';
const FIXTURE_PK1_SHA256 = '83ee80fcbcaf4872ed023e55cb10d7a2b4f1336a182115ea9c000f7449a7a9b0';

const seed = (b: number) => new Uint8Array(32).fill(b);

describe('conformance with the Rust contract', () => {
  it('computes the same signed digest', () => {
    const d = payloadDigest({
      networkPassphrase: '',
      networkId: new Uint8Array(32).fill(7),
      governor: FIXTURE_GOV,
      epoch: 0,
      proposal: 0n,
      action: { kind: 'Mint', to: FIXTURE_TO, amount: 5n },
      memo: 'fixture',
    });
    expect(toHex(d)).toBe(FIXTURE_DIGEST);
  });

  it('signs deterministically like the Rust ml-dsa crate (fixture verified by the contract)', () => {
    const fx = readFileSync(new URL('../contracts/governor/fixtures/ts_approval_sig.hex', import.meta.url), 'utf8').trim();
    const sig = ml_dsa65.sign(fromHex(FIXTURE_DIGEST), signerFromSeed(seed(1)).mlDsaSk, { context: CTX_APPROVE, extraEntropy: false });
    expect(toHex(sig)).toBe(fx);
  });

  it('signs a proposal under ballast:propose:v1 like the Rust crate (fixture verified by the contract)', () => {
    const fx = readFileSync(new URL('../contracts/governor/fixtures/ts_propose_sig.hex', import.meta.url), 'utf8').trim();
    const sig = ml_dsa65.sign(fromHex(FIXTURE_DIGEST), signerFromSeed(seed(1)).mlDsaSk, { context: CTX_PROPOSE, extraEntropy: false });
    expect(toHex(sig)).toBe(fx);
    expect(new TextDecoder().decode(CTX_PROPOSE)).toBe('ballast:propose:v1');
  });

  it('derives the same ML-DSA-65 key from a seed (FIPS 204 KeyGen)', () => {
    expect(toHex(sha256(signerFromSeed(seed(1)).mlDsaPk))).toBe(FIXTURE_PK1_SHA256);
  });
});

describe('signatures', () => {
  const d = sha256(new TextEncoder().encode('proposal'));

  it('verifies with the right context only', () => {
    const k = signerFromSeed(seed(2));
    const a = sign(k, d, CTX_APPROVE);
    expect(a.mlDsaSig).toHaveLength(3309);
    expect(verifyLocal(k, d, CTX_APPROVE, a)).toBe(true);
    expect(verifyLocal(k, d, CTX_CANCEL, a)).toBe(false);
    // A proposer's signature is not an approval, and the other way round.
    expect(verifyLocal(k, d, CTX_PROPOSE, a)).toBe(false);
    expect(verifyLocal(k, d, CTX_APPROVE, sign(k, d, CTX_PROPOSE))).toBe(false);
  });

  it('requires both halves for a hybrid signer', () => {
    const k = signerFromSeed(seed(3), true);
    const a = sign(k, d, CTX_APPROVE);
    expect(a.ed25519Sig).toHaveLength(64);
    expect(verifyLocal(k, d, CTX_APPROVE, a)).toBe(true);
    expect(verifyLocal(k, d, CTX_APPROVE, { mlDsaSig: a.mlDsaSig })).toBe(false);
  });

  it('rejects a signature from another key', () => {
    const a = sign(signerFromSeed(seed(4)), d, CTX_APPROVE);
    expect(verifyLocal(signerFromSeed(seed(5)), d, CTX_APPROVE, a)).toBe(false);
  });
});

describe('actions', () => {
  it('round-trips through ScVal', () => {
    const a = { kind: 'Clawback' as const, from: FIXTURE_TO, amount: 123n };
    const back = decodeAction(scValToNative(xdr.ScVal.fromXDR(actionVal(a).toXDR())));
    expect(back).toEqual(a);
  });

  const roundTrip = (a: Action) => decodeAction(scValToNative(xdr.ScVal.fromXDR(actionVal(a).toXDR())));

  it('round-trips SetPolicy, including i128 amounts above 2^64', () => {
    const a: Action = {
      kind: 'SetPolicy',
      policy: {
        mintWindowSecs: 86_400n,
        mintWindowLimit: 2n ** 70n + 5n,
        supplyCap: I128_MAX,
        timelockSecs: 30n,
        proposalTtlSecs: 604_800n,
      },
    };
    expect(roundTrip(a)).toEqual(a);
  });

  it('round-trips SetSigners with plain and hybrid signers', () => {
    const plain = signerFromSeed(seed(8));
    const hybrid = signerFromSeed(seed(9), true);
    const a: Action = {
      kind: 'SetSigners',
      signers: [
        { mlDsaPk: plain.mlDsaPk, ed25519Pk: undefined },
        { mlDsaPk: hybrid.mlDsaPk, ed25519Pk: hybrid.ed25519Pk },
      ],
      operationalThreshold: 1,
      controlThreshold: 2,
    };
    expect(roundTrip(a)).toEqual(a);
    // A v0.3.0 SetSigners carries one threshold, which applies to both kinds of action.
    const old = scValToNative(xdr.ScVal.fromXDR(actionVal(a).toXDR())) as unknown[];
    expect(decodeAction(old.slice(0, 3))).toMatchObject({ operationalThreshold: 1, controlThreshold: 1 });
  });

  it('encodes PauseMinting and UnpauseMinting as unit variants; only the unpause is a control change', () => {
    for (const kind of ['PauseMinting', 'UnpauseMinting'] as const) {
      expect(actionVal({ kind }).toXDR('base64')).toBe(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(kind)]).toXDR('base64'));
      expect(roundTrip({ kind })).toEqual({ kind });
    }
    expect(TIMELOCKED).toContain('UnpauseMinting');
    expect(TIMELOCKED).not.toContain('PauseMinting');
    expect(describeAction({ kind: 'PauseMinting' })).toBe('Pause minting');
  });

  it('encodes approve_batch entries as SignerApproval structs', () => {
    const k = signerFromSeed(seed(2), true);
    const approval = sign(k, sha256(new TextEncoder().encode('p')), CTX_APPROVE);
    const v = scValToNative(xdr.ScVal.fromXDR(signerApprovalsVal([{ signer: 3, approval }]).toXDR())) as {
      signer: number;
      approval: { ml_dsa_sig: Uint8Array; ed25519_sig: Uint8Array };
    }[];
    expect(v).toHaveLength(1);
    expect(v[0].signer).toBe(3);
    expect(toHex(new Uint8Array(v[0].approval.ml_dsa_sig))).toBe(toHex(approval.mlDsaSig));
    expect(toHex(new Uint8Array(v[0].approval.ed25519_sig))).toBe(toHex(approval.ed25519Sig!));
  });
});

describe('amounts', () => {
  it('parses and formats 7-decimal amounts', () => {
    expect(parseAmount('1,000.5')).toBe(10_005_000_000n);
    expect(formatAmount(10_005_000_000n)).toBe('1,000.5');
    expect(() => parseAmount('1.12345678')).toThrow(/7 decimals/);
    expect(() => parseAmount('-1')).toThrow();
  });

  it('rejects zero', () => {
    expect(() => parseAmount('0')).toThrow(/greater than 0/);
    expect(() => parseAmount('0.0000000')).toThrow(/greater than 0/);
    expect(parseAmount('0.0000001')).toBe(1n);
  });

  it('accepts up to i128 max stroops and rejects one more with a readable message', () => {
    const max = formatAmount(I128_MAX);
    expect(parseAmount(max)).toBe(I128_MAX);
    expect(() => parseAmount(formatAmount(I128_MAX + 1n))).toThrow(/too large/);
    expect(() => parseAmount('9'.repeat(60))).toThrow(/too large/);
    expect(() => parseAmount('9'.repeat(60))).not.toThrow(/Int64/);
  });
});
