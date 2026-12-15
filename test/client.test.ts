import { describe, expect, it } from 'vitest';
import { Keypair, Networks, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { GovernorClient, type Shown } from '../lib/client.ts';
import type { Chain } from '../lib/net.ts';
import { type Action, CTX_APPROVE, CTX_CANCEL, actionVal, payloadDigest, sign, signerFromSeed, verifyLocal } from '../lib/governor.ts';
import { makeBundle } from '../lib/bundle.ts';

const GOV = 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L';
const TO = 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
const key = signerFromSeed(new Uint8Array(32).fill(3));
const shown: Shown = { id: 2n, epoch: 0, action: { kind: 'Mint', to: TO, amount: 5n }, memo: 'shown' };
const swapped: Action = { kind: 'SetAdmin', admin: TO };

const digestOf = (a: Action, memo: string) =>
  payloadDigest({ networkPassphrase: Networks.TESTNET, governor: GOV, epoch: 0, proposal: 2n, action: a, memo });

/** An RPC that answers `proposal` with a different action than the one on screen. */
function lyingChain(digestLies: boolean) {
  const calls: string[] = [];
  const invoked: xdr.ScVal[][] = [];
  const chain = {
    net: { passphrase: Networks.TESTNET },
    async view(_id: string, method: string, args: xdr.ScVal[] = []) {
      calls.push(method);
      if (method === 'digest') {
        // An honest node hashes what it is asked; a lying one answers for the swapped action.
        const asked = args[1].toXDR('base64') === actionVal(shown.action).toXDR('base64');
        return nativeToScVal(Buffer.from(digestLies || !asked ? digestOf(swapped, 'lie') : digestOf(shown.action, scValToNative(args[2]))));
      }
      // Would serve the swapped action; the client must never ask.
      if (method === 'proposal') throw new Error('client re-read the proposal');
      throw new Error(`unexpected view ${method}`);
    },
    async invoke(_kp: Keypair, _id: string, method: string, args: xdr.ScVal[]) {
      calls.push(method);
      invoked.push(args);
      return { hash: 'h', returnValue: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Pending')]) };
    },
  };
  return { chain: chain as unknown as Chain, calls, invoked };
}

describe('GovernorClient signs only the displayed payload', () => {
  it('signs the shown proposal without re-reading it from the RPC', async () => {
    const { chain, calls, invoked } = lyingChain(false);
    const r = await new GovernorClient(chain, GOV).approve(Keypair.random(), shown, 0, key);
    expect(r.status).toBe('Pending');
    expect(calls).toEqual(['digest', 'approve']);
    const sig = scValToNative(invoked[0][2]) as { ml_dsa_sig: Uint8Array };
    const approval = { mlDsaSig: new Uint8Array(sig.ml_dsa_sig) };
    expect(verifyLocal(key, digestOf(shown.action, shown.memo), CTX_APPROVE, approval)).toBe(true);
    expect(verifyLocal(key, digestOf(swapped, shown.memo), CTX_APPROVE, approval)).toBe(false);
  });

  it('refuses to sign when the contract digest differs from the local one', async () => {
    const { chain, calls } = lyingChain(true);
    await expect(new GovernorClient(chain, GOV).cancel(Keypair.random(), shown, 0, key)).rejects.toThrow(/digest mismatch/);
    expect(calls).toEqual(['digest']);
  });
});

const signers = [1, 2, 3].map((b) => signerFromSeed(new Uint8Array(32).fill(b)));

/** A governor with `signers`, whose proposal reads go through `read` (undefined: archived). */
function govChain(read: (id: bigint) => Record<string, unknown> | undefined, legacy = false) {
  const invoked: { method: string; args: xdr.ScVal[] }[] = [];
  const config = {
    asset: GOV,
    signers: signers.map((s) => ({ ml_dsa_pk: Buffer.from(s.mlDsaPk), ed25519_pk: null })),
    ...(legacy ? { threshold: 2 } : { operational_threshold: 2, control_threshold: 3 }),
    policy: { mint_window_secs: 60n, mint_window_limit: 1n, supply_cap: 1n, timelock_secs: 60n, proposal_ttl_secs: 300n },
    epoch: 0,
    next_id: 3n,
  };
  const chain = {
    net: { passphrase: Networks.TESTNET },
    async view(_id: string, method: string, args: xdr.ScVal[] = []) {
      if (method === 'config') return nativeToScVal(config);
      if (method === 'proposal') {
        const p = read(BigInt(scValToNative(args[0])));
        if (!p) throw new Error('proposal: HostError: Error(Storage, MissingValue)\nentry is archived');
        return nativeToScVal(p);
      }
      throw new Error(`unexpected view ${method}`);
    },
    async invoke(_kp: Keypair, _id: string, method: string, args: xdr.ScVal[]) {
      invoked.push({ method, args });
      return { hash: 'h', returnValue: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Executed')]) };
    },
  };
  return { chain: chain as unknown as Chain, invoked };
}

const stored = (id: bigint, threshold?: number) => ({
  action: ['Mint', TO, 5n],
  memo: `m${id}`,
  epoch: 0,
  created_at: 10n,
  proposer: 0,
  ...(threshold === undefined ? {} : { threshold }),
  approvals: 1,
  approved_at: 0n,
  execute_after: 0n,
  expires_at: 400n,
  status: ['Pending'],
});

describe('GovernorClient.proposals', () => {
  it('shows the rest and marks the id of a proposal that cannot be read', async () => {
    const { chain } = govChain((id) => (id === 1n ? undefined : stored(id, 2)));
    const rows = await new GovernorClient(chain, GOV).proposals(20);
    expect(rows.map((r) => r.id)).toEqual([2n, 1n, 0n]);
    expect('missing' in rows[1] && rows[1].missing).toMatch(/MissingValue/);
    expect('missing' in rows[0]).toBe(false);
    expect(rows[0]).toMatchObject({ memo: 'm2', threshold: 2, approvals: [0] });
  });

  it('fails when no proposal can be read', async () => {
    const { chain } = govChain(() => undefined);
    await expect(new GovernorClient(chain, GOV).proposals(20)).rejects.toThrow(/MissingValue/);
  });

  it('reads a v0.3.0 config and proposals through the single threshold', async () => {
    const { chain } = govChain((id) => stored(id), true);
    const gov = new GovernorClient(chain, GOV);
    const cfg = await gov.config();
    expect([cfg.operationalThreshold, cfg.controlThreshold]).toEqual([2, 2]);
    const rows = await gov.proposals(1, cfg);
    expect(rows[0]).toMatchObject({ threshold: 2 });
  });
});

describe('GovernorClient.approveBatch', () => {
  const p: Shown = { id: 2n, epoch: 0, action: { kind: 'Mint', to: TO, amount: 5n }, memo: 'batch' };
  const d = payloadDigest({ networkPassphrase: Networks.TESTNET, governor: GOV, epoch: 0, proposal: 2n, action: p.action, memo: p.memo });
  const bundle = (slot: number, kind: 'approve' | 'cancel' = 'approve', key = signers[slot]) =>
    makeBundle({ networkPassphrase: Networks.TESTNET, governor: GOV }, p, slot, kind, d, sign(key, d, kind === 'approve' ? CTX_APPROVE : CTX_CANCEL));

  it('checks every bundle and sends them in one approve_batch call', async () => {
    const { chain, invoked } = govChain((id) => stored(id, 2));
    const r = await new GovernorClient(chain, GOV).approveBatch(Keypair.random(), p, [bundle(1), bundle(2)]);
    expect(r.status).toBe('Executed');
    expect(invoked.map((x) => x.method)).toEqual(['approve_batch']);
    expect(scValToNative(invoked[0].args[0])).toBe(2n);
    const list = scValToNative(invoked[0].args[1]) as { signer: number; approval: { ml_dsa_sig: Uint8Array } }[];
    expect(list.map((x) => x.signer)).toEqual([1, 2]);
    expect(verifyLocal(signers[2], d, CTX_APPROVE, { mlDsaSig: new Uint8Array(list[1].approval.ml_dsa_sig) })).toBe(true);
  });

  it('sends nothing when one bundle is bad, repeated or a cancellation', async () => {
    const { chain, invoked } = govChain((id) => stored(id, 2));
    const gov = new GovernorClient(chain, GOV);
    await expect(gov.approveBatch(Keypair.random(), p, [bundle(1), bundle(1)])).rejects.toThrow(/Two bundles come from signer 1/);
    await expect(gov.approveBatch(Keypair.random(), p, [bundle(1), bundle(2, 'approve', signers[1])])).rejects.toThrow(/does not verify against signer 2/);
    await expect(gov.approveBatch(Keypair.random(), p, [bundle(1), bundle(2, 'cancel')])).rejects.toThrow(/cancellation/);
    await expect(gov.approveBatch(Keypair.random(), p, [])).rejects.toThrow(/No approval bundles/);
    expect(invoked).toEqual([]);
  });
});

describe('GovernorClient.openControlChanges', () => {
  const NOW = 100;
  const control: Record<number, Record<string, unknown>> = {
    4: { action: ['SetAdmin', TO], status: ['Approved'], expires_at: 400n },
    9: { action: ['UnpauseMinting'], status: ['Pending'], expires_at: 400n },
    12: { action: ['SetAdmin', TO], status: ['Cancelled'], expires_at: 400n },
    17: { action: ['SetAdmin', TO], status: ['Pending'], expires_at: 50n },
  };
  /** 20 proposals, mostly pending mints; counts reads and how many are in flight at once. */
  function scanChain() {
    const reads: bigint[] = [];
    const st = { inFlight: 0, maxInFlight: 0, fail: new Set([2n]) };
    const config = {
      asset: GOV,
      signers: signers.map((s) => ({ ml_dsa_pk: Buffer.from(s.mlDsaPk), ed25519_pk: null })),
      operational_threshold: 2,
      control_threshold: 3,
      policy: { mint_window_secs: 60n, mint_window_limit: 1n, supply_cap: 1n, timelock_secs: 60n, proposal_ttl_secs: 300n },
      epoch: 0,
      next_id: 20n,
      mint_paused: true,
    };
    const chain = {
      net: { passphrase: Networks.TESTNET },
      async view(_id: string, method: string, args: xdr.ScVal[] = []) {
        if (method === 'config') return nativeToScVal(config);
        const id = BigInt(scValToNative(args[0]));
        reads.push(id);
        st.inFlight++;
        st.maxInFlight = Math.max(st.maxInFlight, st.inFlight);
        await new Promise((r) => setTimeout(r, 2));
        st.inFlight--;
        if (st.fail.has(id)) throw new Error('proposal: HostError: Error(Storage, MissingValue)');
        return nativeToScVal({ ...stored(id, 2), ...control[Number(id)] });
      },
    };
    return { chain: chain as unknown as Chain, reads, st };
  }

  it('scans every id at most 6 at a time and reads again only open control changes', async () => {
    const { chain, reads, st } = scanChain();
    const gov = new GovernorClient(chain, GOV);
    const cfg = await gov.config();
    expect(cfg.mintPaused).toBe(true);
    const cache = new Map();
    const first = await gov.openControlChanges(cfg, NOW, cache);
    expect(first.open.map((p) => [p.id, p.action.kind, p.status])).toEqual([
      [4n, 'SetAdmin', 'Approved'],
      [9n, 'UnpauseMinting', 'Pending'],
    ]);
    expect(first.unreadable).toEqual([2n]);
    expect(reads).toHaveLength(20);
    expect(st.maxInFlight).toBe(6);
    // Mints, the cancelled and the expired change come from the cache; the unreadable id is tried again.
    reads.length = 0;
    st.fail.clear();
    const second = await gov.openControlChanges(cfg, NOW, cache);
    expect(reads.sort((a, b) => Number(a - b))).toEqual([2n, 4n, 9n]);
    expect(second.open.map((p) => p.id)).toEqual([4n, 9n]);
    expect(second.unreadable).toEqual([]);
  });

  it('pages back from a given id', async () => {
    const { chain } = scanChain();
    const rows = await new GovernorClient(chain, GOV).proposals(5, undefined, 7n);
    expect(rows.map((r) => r.id)).toEqual([7n, 6n, 5n, 4n, 3n]);
  });
});
