import { describe, expect, it } from 'vitest';
import { Keypair, Networks, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { GovernorClient, type Shown } from '../lib/client.ts';
import type { Chain } from '../lib/net.ts';
import { type Action, CTX_APPROVE, actionVal, payloadDigest, signerFromSeed, verifyLocal } from '../lib/governor.ts';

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
