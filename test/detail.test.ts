import { describe, expect, it } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk';
import { type Policy, type SignerPub, fingerprint, signerFromSeed } from '../lib/governor.ts';
import { actionDetail } from '../lib/detail.ts';

const TO = 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
const C = 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L';
const pub = (b: number, hybrid = false): SignerPub => {
  const k = signerFromSeed(new Uint8Array(32).fill(b), hybrid);
  return { mlDsaPk: k.mlDsaPk, ed25519Pk: k.ed25519Pk };
};
const policy: Policy = {
  mintWindowSecs: 86_400n,
  mintWindowLimit: 1_000_000n * 10_000_000n,
  supplyCap: 10_000_000n * 10_000_000n,
  timelockSecs: 172_800n,
  proposalTtlSecs: 90_000n,
};
const fact = (d: ReturnType<typeof actionDetail>, label: string) => d.facts.find((f) => f.label === label);

describe('actionDetail', () => {
  it('Mint: full recipient, amount in the asset and in stroops', () => {
    const d = actionDetail({ kind: 'Mint', to: TO, amount: 2_500_000_000_000n }, { code: 'QBOND' });
    expect(d.summary).toBe('Mint 250,000 QBOND to GACQ…KG7N');
    expect(d.address).toBe(TO);
    expect(fact(d, 'Recipient')).toEqual({ label: 'Recipient', value: TO, mono: true });
    expect(fact(d, 'Amount')?.value).toBe('250,000 QBOND');
    expect(fact(d, 'Amount, raw')?.value).toBe('2,500,000,000,000 stroops (7 decimals)');
  });

  it('Clawback: full holder and amount', () => {
    const d = actionDetail({ kind: 'Clawback', from: TO, amount: 15_000_000n }, { code: 'QBOND' });
    expect(fact(d, 'From')?.value).toBe(TO);
    expect(fact(d, 'Amount')?.value).toBe('1.5 QBOND');
  });

  it('Freeze and Unfreeze: full holder and the effect', () => {
    const f = actionDetail({ kind: 'SetAuthorized', id: TO, authorized: false }, { code: 'QBOND' });
    expect(fact(f, 'Holder')?.value).toBe(TO);
    expect(fact(f, 'Effect')?.value).toMatch(/can no longer send or receive QBOND/);
    const u = actionDetail({ kind: 'SetAuthorized', id: TO, authorized: true }, { code: 'QBOND' });
    expect(u.summary).toBe('Unfreeze GACQ…KG7N');
    expect(fact(u, 'Effect')?.value).toMatch(/can send and receive QBOND again/);
  });

  it('PauseMinting and UnpauseMinting: the effect and which threshold and delay apply', () => {
    const p = actionDetail({ kind: 'PauseMinting' }, { code: 'QBOND' });
    expect(p.summary).toBe('Pause minting');
    expect(fact(p, 'Effect')?.value).toBe('Every mint of QBOND fails until an Unpause minting change executes. Freeze and clawback still work.');
    expect(fact(p, 'Approvals')?.value).toMatch(/^Operational threshold; .* no timelock and no veto/);
    const u = actionDetail({ kind: 'UnpauseMinting' }, { code: 'QBOND' });
    expect(fact(u, 'Approvals')?.value).toMatch(/^Control threshold, then the timelock/);
  });

  it('SetAdmin: the full new admin', () => {
    const d = actionDetail({ kind: 'SetAdmin', admin: C });
    expect(fact(d, 'New admin')).toEqual({ label: 'New admin', value: C, mono: true });
    expect(d.address).toBe(C);
  });

  it('SetPolicy: every field with units, old to new, and a paused mint', () => {
    const next: Policy = { ...policy, mintWindowLimit: 0n, timelockSecs: 3_600n };
    const d = actionDetail({ kind: 'SetPolicy', policy: next }, { code: 'QBOND', current: { signers: [], operationalThreshold: 1, controlThreshold: 1, policy } });
    expect(d.facts.map((f) => f.label)).toEqual(['Mint window', 'Most minted per window', 'Supply cap, net of clawbacks', 'Timelock on control changes', 'Proposal time to live']);
    expect(fact(d, 'Mint window')).toEqual({ label: 'Mint window', value: '86,400 s (1 d)', was: '86,400 s (1 d)' });
    expect(fact(d, 'Most minted per window')).toEqual({ label: 'Most minted per window', value: '0 QBOND (minting paused)', was: '1,000,000 QBOND' });
    expect(fact(d, 'Supply cap, net of clawbacks')?.value).toBe('10,000,000 QBOND');
    expect(fact(d, 'Timelock on control changes')).toEqual({ label: 'Timelock on control changes', value: '3,600 s (1 h)', was: '172,800 s (2 d)' });
    expect(fact(d, 'Proposal time to live')?.value).toBe('90,000 s (25 h)');
    // Without the current policy there is nothing to compare.
    expect(fact(actionDetail({ kind: 'SetPolicy', policy: next }), 'Mint window')?.was).toBeUndefined();
  });

  it('SetSigners: added, removed and kept signers, and both thresholds old to new', () => {
    const [a, b, c, d] = [pub(1), pub(2), pub(3), pub(4)];
    const r = actionDetail(
      { kind: 'SetSigners', signers: [a, d, c], operationalThreshold: 2, controlThreshold: 2 },
      { current: { signers: [a, b, c], operationalThreshold: 2, controlThreshold: 3, policy } },
    );
    expect(fact(r, 'Operational approvals')).toEqual({ label: 'Operational approvals', value: '2 of 3', was: '2 of 3' });
    expect(fact(r, 'Control approvals')).toEqual({ label: 'Control approvals', value: '2 of 3', was: '3 of 3' });
    expect(r.signers).toEqual([
      { index: 0, was: 0, fingerprint: fingerprint(a.mlDsaPk), mark: 'kept' },
      { index: 1, fingerprint: fingerprint(d.mlDsaPk), mark: 'added' },
      { index: 2, was: 2, fingerprint: fingerprint(c.mlDsaPk), mark: 'kept' },
      { was: 1, fingerprint: fingerprint(b.mlDsaPk), mark: 'removed' },
    ]);
  });

  it('SetSigners: a hybrid signer whose Ed25519 key changes is changed, not kept', () => {
    const h = pub(5, true);
    const other = pub(6, true).ed25519Pk!;
    const swapped: SignerPub = { mlDsaPk: h.mlDsaPk, ed25519Pk: other };
    const r = actionDetail(
      { kind: 'SetSigners', signers: [swapped, pub(7)], operationalThreshold: 1, controlThreshold: 2 },
      { current: { signers: [h, pub(7)], operationalThreshold: 1, controlThreshold: 2, policy } },
    );
    expect(r.signers![0]).toEqual({
      index: 0,
      was: 0,
      fingerprint: fingerprint(h.mlDsaPk),
      ed25519: StrKey.encodeEd25519PublicKey(Buffer.from(other)),
      ed25519Was: StrKey.encodeEd25519PublicKey(Buffer.from(h.ed25519Pk!)),
      mark: 'changed',
    });
    expect(r.signers![1].mark).toBe('kept');
    expect(r.signers).toHaveLength(2);
    // Dropping the Ed25519 key is a change too.
    const dropped = actionDetail(
      { kind: 'SetSigners', signers: [{ mlDsaPk: h.mlDsaPk }], operationalThreshold: 1, controlThreshold: 1 },
      { current: { signers: [h], operationalThreshold: 1, controlThreshold: 1, policy } },
    );
    expect(dropped.signers![0]).toMatchObject({ mark: 'changed', ed25519Was: StrKey.encodeEd25519PublicKey(Buffer.from(h.ed25519Pk!)) });
    expect(dropped.signers![0].ed25519).toBeUndefined();
  });

  it('SetSigners without the current set lists the signers unmarked', () => {
    const h = pub(5, true);
    const r = actionDetail({ kind: 'SetSigners', signers: [h], operationalThreshold: 1, controlThreshold: 1 });
    expect(r.signers).toEqual([{ index: 0, fingerprint: fingerprint(h.mlDsaPk), ed25519: StrKey.encodeEd25519PublicKey(Buffer.from(h.ed25519Pk!)) }]);
    expect(fact(r, 'Control approvals')).toEqual({ label: 'Control approvals', value: '1 of 1' });
  });
});
