// The migration path, one function per on-chain step. Used by the CLI demo and the web wizard.
import {
  Address,
  Asset,
  AuthClawbackEnabledFlag,
  AuthRevocableFlag,
  Keypair,
  Operation,
  type Signer,
  StrKey,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { Chain, Sent } from './net.ts';
import { type Policy, type SignerPub, fromHex, policyVal, signersVal, toHex } from './governor.ts';

async function classic(chain: Chain, src: Keypair, ops: xdr.Operation[]): Promise<Sent> {
  const b = await chain.builder(src.publicKey());
  ops.forEach((o) => b.addOperation(o));
  return chain.submit(b.build(), [src], false);
}

/** Issuer flags must be set before holders open trustlines for clawback to apply to them. */
export function setIssuerFlags(chain: Chain, issuer: Keypair, clawback: boolean): Promise<Sent> {
  const flags = clawback ? AuthRevocableFlag | AuthClawbackEnabledFlag : AuthRevocableFlag;
  return classic(chain, issuer, [Operation.setOptions({ setFlags: flags as 10 })]);
}

export function openTrustline(chain: Chain, holder: Keypair, asset: Asset): Promise<Sent> {
  return classic(chain, holder, [Operation.changeTrust({ asset })]);
}

export async function deploySac(chain: Chain, payer: Keypair, asset: Asset): Promise<Sent & { id: string }> {
  const id = asset.contractId(chain.net.passphrase);
  const b = await chain.builder(payer.publicKey());
  const r = await chain.submit(b.addOperation(Operation.createStellarAssetContract({ asset })).build(), [payer]);
  return { ...r, id };
}

/** True when this Wasm is already installed on the network; RPC failures are rethrown, not read as "missing". */
export async function wasmInstalled(chain: Chain, hashHex: string): Promise<boolean> {
  try {
    await chain.server.getContractWasmByHash(hashHex, 'hex');
    return true;
  } catch (e) {
    // The SDK rejects with { code: 404 } only when the ledger has no such entry.
    if ((e as { code?: number })?.code === 404) return false;
    throw e;
  }
}

export async function uploadWasm(chain: Chain, payer: Keypair, wasm: Uint8Array): Promise<Sent & { hash: string; wasmHash: string }> {
  const b = await chain.builder(payer.publicKey());
  const r = await chain.submit(b.addOperation(Operation.uploadContractWasm({ wasm: Buffer.from(wasm) })).build(), [payer]);
  return { ...r, wasmHash: toHex(scValToNative(r.returnValue!) as Uint8Array) };
}

export async function deployGovernor(
  chain: Chain,
  payer: Keypair,
  wasmHash: string,
  sac: string,
  signers: SignerPub[],
  operationalThreshold: number,
  controlThreshold: number,
  policy: Policy,
): Promise<Sent & { id: string }> {
  const b = await chain.builder(payer.publicKey());
  const op = Operation.createCustomContract({
    address: new Address(payer.publicKey()),
    wasmHash: Buffer.from(fromHex(wasmHash)),
    salt: Buffer.from(crypto.getRandomValues(new Uint8Array(32))),
    constructorArgs: [
      new Address(sac).toScVal(),
      signersVal(signers),
      xdr.ScVal.scvU32(operationalThreshold),
      xdr.ScVal.scvU32(controlThreshold),
      policyVal(policy),
    ],
  });
  const r = await chain.submit(b.addOperation(op).build(), [payer]);
  return { ...r, id: Address.fromScVal(r.returnValue!).toString() };
}

export function handAdminToGovernor(chain: Chain, issuer: Keypair, sac: string, governor: string): Promise<Sent> {
  return chain.invoke(issuer, sac, 'set_admin', [new Address(governor).toScVal()]);
}

/** Signer to remove, from its StrKey: G… Ed25519, X… sha256 hash, T… pre-authorised tx, P… signed payload. */
export function signerToRemove(k: string): Signer.Ed25519PublicKey | Signer.Sha256Hash | Signer.PreAuthTx | Signer.Ed25519SignedPayload {
  if (k.startsWith('G')) return { ed25519PublicKey: k };
  if (k.startsWith('X')) return { sha256Hash: Buffer.from(StrKey.decodeSha256Hash(k)) };
  if (k.startsWith('T')) return { preAuthTx: Buffer.from(StrKey.decodePreAuthTx(k)) };
  if (k.startsWith('P')) return { ed25519SignedPayload: k };
  throw new Error(`unknown signer key type: ${k}`);
}

/** Irreversible: remove every other signer (any type), then set the master weight to 0, in one transaction. */
export function lockIssuer(chain: Chain, issuer: Keypair, otherSigners: string[] = []): Promise<Sent> {
  return classic(chain, issuer, [
    ...otherSigners.map((k) => Operation.setOptions({ signer: { ...signerToRemove(k), weight: 0 } })),
    Operation.setOptions({ masterWeight: 0, lowThreshold: 1, medThreshold: 1, highThreshold: 1 }),
  ]);
}
