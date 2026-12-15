import { describe, expect, it } from 'vitest';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { signerToRemove, wasmInstalled } from '../lib/deploy.ts';
import type { Chain } from '../lib/net.ts';

const chainWith = (lookup: () => Promise<unknown>) => ({ server: { getContractWasmByHash: lookup } }) as unknown as Chain;

describe('wasmInstalled', () => {
  it('reads only a real "not found" as not installed', async () => {
    expect(await wasmInstalled(chainWith(async () => new Uint8Array(1)), 'aa')).toBe(true);
    expect(await wasmInstalled(chainWith(() => Promise.reject({ code: 404, message: 'Could not obtain contract wasm from server' })), 'aa')).toBe(false);
  });

  it('rethrows RPC errors', async () => {
    await expect(wasmInstalled(chainWith(() => Promise.reject(new Error('Request failed with status code 429'))), 'aa')).rejects.toThrow(/429/);
  });
});

describe('signerToRemove', () => {
  it('maps every Stellar signer key type', () => {
    const g = Keypair.random().publicKey();
    const hash = new Uint8Array(32).fill(9);
    expect(signerToRemove(g)).toEqual({ ed25519PublicKey: g });
    expect(signerToRemove(StrKey.encodeSha256Hash(Buffer.from(hash)))).toEqual({ sha256Hash: Buffer.from(hash) });
    expect(signerToRemove(StrKey.encodePreAuthTx(Buffer.from(hash)))).toEqual({ preAuthTx: Buffer.from(hash) });
    expect(() => signerToRemove('Zbad')).toThrow();
  });
});

describe('lock operation', () => {
  it('builds removal ops for hash and pre-auth signers', async () => {
    const { Operation } = await import('@stellar/stellar-sdk');
    const h = StrKey.encodeSha256Hash(Buffer.alloc(32, 1));
    expect(() => Operation.setOptions({ signer: { ...signerToRemove(h), weight: 0 } }).toXDR()).not.toThrow();
  });
});
