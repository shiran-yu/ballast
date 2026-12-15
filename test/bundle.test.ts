import { describe, expect, it } from 'vitest';
import { Networks } from '@stellar/stellar-sdk';
import { checkBundle, decodeBundle, encodeBundle, makeBundle, splitBundles, submitBlocker, type Bundle } from '../lib/bundle.ts';
import type { GovProposal, Shown } from '../lib/client.ts';
import { CTX_APPROVE, CTX_CANCEL, payloadDigest, sign, signerFromSeed } from '../lib/governor.ts';

const GOV = 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L';
const OTHER_GOV = 'CAUJVOTPPPKUMRYUZNCHDNG3EB7PYMFTCLPMORODPRKZPPMCOVTW4GJK';
const TO = 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
const NET = Networks.TESTNET;

const s0 = signerFromSeed(new Uint8Array(32).fill(1));
const s1 = signerFromSeed(new Uint8Array(32).fill(2), true);
const signers = [s0, s1];
const shown: Shown = { id: 3n, epoch: 0, action: { kind: 'Mint', to: TO, amount: 10_000_000n }, memo: 'ref 7' };
const ctx = { networkPassphrase: NET, governor: GOV, proposal: shown, signers };

function bundle(signer: number, kind: 'approve' | 'cancel' = 'approve', p: Shown = shown, gov = GOV): Bundle {
  const d = payloadDigest({ networkPassphrase: NET, governor: gov, epoch: p.epoch, proposal: p.id, action: p.action, memo: p.memo });
  return makeBundle({ networkPassphrase: NET, governor: gov }, p, signer, kind, d, sign(signers[signer], d, kind === 'approve' ? CTX_APPROVE : CTX_CANCEL));
}

describe('approval bundles', () => {
  it('round-trips through text and verifies', () => {
    const b = bundle(1);
    const text = encodeBundle(b);
    expect(text.startsWith('ballast1.')).toBe(true);
    expect(text).toMatch(/^[A-Za-z0-9._-]+$/);
    const back = decodeBundle(`  ${text.slice(0, 40)}\n${text.slice(40)}  `);
    expect(back).toEqual(b);
    const { approval } = checkBundle(back, ctx);
    expect(approval.ed25519Sig?.length).toBe(64);
  });

  it('checks cancel bundles under the cancel context', () => {
    expect(() => checkBundle(bundle(0, 'cancel'), ctx)).not.toThrow();
    expect(() => checkBundle({ ...bundle(0, 'cancel'), kind: 'approve' }, ctx)).toThrow(/does not verify/);
  });

  it('rejects a digest that is not the displayed proposal', () => {
    const other: Shown = { ...shown, action: { kind: 'SetAdmin', admin: TO } };
    // Honestly signed, but for another action than the chain holds for #3.
    expect(() => checkBundle(bundle(0, 'approve', other), ctx)).toThrow(/digest does not match/);
    // Digest field edited to the right value while the signature covers the other action.
    const forged = { ...bundle(0, 'approve', other), digest: bundle(0).digest };
    expect(() => checkBundle(forged, ctx)).toThrow(/does not verify/);
  });

  it('rejects a bundle that names the wrong signer', () => {
    expect(() => checkBundle({ ...bundle(0), signer: 1 }, ctx)).toThrow(/does not verify against signer 1/);
    expect(() => checkBundle({ ...bundle(0), signer: 5 }, ctx)).toThrow(/not in this governor/);
  });

  it('rejects a bundle for another governor, network or proposal', () => {
    expect(() => checkBundle(bundle(0, 'approve', shown, OTHER_GOV), ctx)).toThrow(/for governor CAUJ…4GJK/);
    expect(() => checkBundle({ ...bundle(0), net: '00'.repeat(32) }, ctx)).toThrow(/another network/);
    expect(() => checkBundle({ ...bundle(0), id: '4' }, ctx)).toThrow(/proposal #4, not #3/);
    expect(() => checkBundle({ ...bundle(0), epoch: 1 }, ctx)).toThrow(/epoch 1/);
  });

  it('splits several pasted bundles, however they are wrapped', () => {
    const [a, b] = [encodeBundle(bundle(0)), encodeBundle(bundle(1))];
    const parts = splitBundles(`\n ${a.slice(0, 30)}\n${a.slice(30)}\n\n${b}  `);
    expect(parts).toEqual([a, b]);
    expect(parts.map((t) => decodeBundle(t).signer)).toEqual([0, 1]);
    expect(splitBundles(a + b)).toEqual([a, b]);
    expect(splitBundles('  \n')).toEqual([]);
    expect(() => decodeBundle(splitBundles(`junk ${a}`)[0])).toThrow(/Not an approval bundle/);
  });

  it('refuses damaged text', () => {
    expect(() => decodeBundle('hello')).toThrow(/Not an approval bundle/);
    expect(() => decodeBundle('ballast1.!!!')).toThrow(/damaged/);
    const text = encodeBundle({ ...bundle(0), kind: 'execute' as 'approve' });
    expect(() => decodeBundle(text)).toThrow(/damaged or from an unknown version/);
  });
});

describe('submitBlocker mirrors the contract', () => {
  const s2 = signerFromSeed(new Uint8Array(32).fill(9));
  const cfg = { epoch: 0, signers: [s0, s1, s2] };
  const base: GovProposal = {
    ...shown,
    createdAt: 1_000,
    approvals: [0],
    threshold: 2,
    approvedAt: 0,
    proposer: 0,
    executeAfter: 0,
    expiresAt: 2_000,
    status: 'Pending',
  };
  const b = (signer: number, kind: 'approve' | 'cancel' = 'approve') => ({ ...bundle(0, kind), signer });

  it('lets an approval through while pending and open', () => {
    expect(submitBlocker([b(1)], base, cfg, 1_500)).toBeUndefined();
    expect(submitBlocker([b(1)], base, cfg, 2_000)).toBeUndefined();
  });

  it('refuses an approval once the proposal has expired by ledger time', () => {
    expect(submitBlocker([b(1)], base, cfg, 2_001)).toMatch(/^Proposal #3 expired at 1970-01-01 00:33 UTC/);
  });

  it('refuses stale, closed and repeated approvals', () => {
    expect(submitBlocker([b(1)], base, { ...cfg, epoch: 1 }, 1_500)).toMatch(/stale/);
    expect(submitBlocker([b(1)], { ...base, status: 'Approved' }, cfg, 1_500)).toMatch(/is approved, so it takes no more approvals/);
    expect(submitBlocker([b(1), b(0)], base, cfg, 1_500)).toBe('Signer 0 has already approved #3.');
  });

  it('refuses approvals that would complete a mint while minting is paused', () => {
    expect(submitBlocker([b(1)], base, { ...cfg, mintPaused: true }, 1_500)).toMatch(/^Minting is paused: these approvals would complete mint #3/);
    expect(submitBlocker([b(1)], { ...base, threshold: 3 }, { ...cfg, mintPaused: true }, 1_500)).toBeUndefined();
  });

  it('cancel: the proposer withdraws while pending; nobody else cancels a mint', () => {
    expect(submitBlocker([b(0, 'cancel')], base, cfg, 1_500)).toBeUndefined();
    // The contract has no expiry check on cancel.
    expect(submitBlocker([b(0, 'cancel')], base, cfg, 9_999)).toBeUndefined();
    expect(submitBlocker([b(1, 'cancel')], base, cfg, 1_500)).toMatch(/^Only signer 0, who proposed #3, can withdraw it/);
    expect(submitBlocker([b(0, 'cancel')], { ...base, status: 'Executed' }, cfg, 1_500)).toMatch(/nothing to cancel/);
  });

  it('cancel: a control change is vetoed only by a signer it keeps, whole', () => {
    const rotate: GovProposal = {
      ...base,
      status: 'Approved',
      action: { kind: 'SetSigners', signers: [s0, { mlDsaPk: s1.mlDsaPk }], operationalThreshold: 1, controlThreshold: 2 },
    };
    // Kept signer 0 may veto, even after approval; the proposer cannot withdraw once approved, but here it is kept.
    expect(submitBlocker([b(0, 'cancel')], rotate, cfg, 1_500)).toBeUndefined();
    // Signer 1 keeps its ML-DSA key but loses its Ed25519 key: replaced, so no veto.
    expect(submitBlocker([b(1, 'cancel')], rotate, cfg, 1_500)).toMatch(/^Signer 1 cannot veto #3: the change removes or replaces it/);
    expect(submitBlocker([b(2, 'cancel')], rotate, cfg, 1_500)).toMatch(/^Signer 2 cannot veto/);
    const admin: GovProposal = { ...base, proposer: 1, action: { kind: 'SetAdmin', admin: TO } };
    expect(submitBlocker([b(2, 'cancel')], admin, cfg, 1_500)).toBeUndefined();
  });
});
