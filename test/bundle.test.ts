import { describe, expect, it } from 'vitest';
import { Networks } from '@stellar/stellar-sdk';
import { checkBundle, decodeBundle, encodeBundle, makeBundle, splitBundles, type Bundle } from '../lib/bundle.ts';
import type { Shown } from '../lib/client.ts';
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
