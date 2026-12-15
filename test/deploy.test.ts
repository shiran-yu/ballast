import { describe, expect, it } from 'vitest';
import { wasmInstalled } from '../lib/deploy.ts';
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
