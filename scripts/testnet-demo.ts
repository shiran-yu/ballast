// End-to-end testnet run: issue an asset, hand its SAC admin to a Ballast Governor
// (2-of-3 ML-DSA-65), lock the issuer's Ed25519 key, then govern the asset.
// Usage: npx tsx scripts/testnet-demo.ts [--wasm path] [--out file]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Address, Asset, Keypair, Operation, AuthClawbackEnabledFlag, AuthRevocableFlag, scValToNative, xdr } from '@stellar/stellar-sdk';
import { Chain } from '../lib/net.ts';
import {
  type Action,
  type Policy,
  CTX_APPROVE,
  actionVal,
  approvalVal,
  i128,
  newSigner,
  payloadDigest,
  policyVal,
  sign,
  signersVal,
  toHex,
  describe,
} from '../lib/governor.ts';

const arg = (name: string, dflt: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const WASM = arg('--wasm', 'target/wasm32v1-none/release/ballast_governor.wasm');
const OUT = arg('--out', '.ballast/testnet-demo.json');

const chain = new Chain();
const log: { step: string; hash?: string; note?: string }[] = [];
const step = (s: string, hash?: string, note?: string) => {
  log.push({ step: s, hash, note });
  console.log(`- ${s}${hash ? `  ${chain.link('tx', hash)}` : ''}${note ? `  (${note})` : ''}`);
};

const issuer = Keypair.random();
const holder = Keypair.random();
const operator = Keypair.random();
const code = 'QBOND';
const asset = new Asset(code, issuer.publicKey());
const sacId = asset.contractId(chain.net.passphrase);
const signers = [newSigner(), newSigner(), newSigner()];
const DAY = 86_400n;
const policy: Policy = {
  mintWindowSecs: DAY,
  mintWindowLimit: 1_000_000n * 10_000_000n,
  supplyCap: 10_000_000n * 10_000_000n,
  timelockSecs: 2n * DAY,
  proposalTtlSecs: 7n * DAY,
};

async function classic(src: Keypair, ops: xdr.Operation[]) {
  const b = await chain.builder(src.publicKey());
  ops.forEach((o) => b.addOperation(o));
  return chain.submit(b.build(), [src], false);
}

async function propose(gov: string, signer: number, action: Action, memo: string) {
  const cfg = scValToNative(await chain.view(gov, 'config'));
  const id = BigInt(cfg.next_id);
  const digest = payloadDigest({ networkPassphrase: chain.net.passphrase, governor: gov, epoch: cfg.epoch, proposal: id, action, memo });
  const onchain = scValToNative(
    await chain.view(gov, 'digest', [xdr.ScVal.scvU64(xdr.Uint64.fromString(id.toString())), actionVal(action), xdr.ScVal.scvString(memo)]),
  ) as Buffer;
  if (toHex(onchain) !== toHex(digest)) throw new Error('local digest differs from contract digest');
  const a = sign(signers[signer], digest, CTX_APPROVE);
  const r = await chain.invoke(operator, gov, 'propose', [
    xdr.ScVal.scvU32(signer),
    actionVal(action),
    xdr.ScVal.scvString(memo),
    approvalVal(a),
  ]);
  step(`signer ${signer} proposes #${id}: ${describe(action, code)}`, r.hash, 'digest matched contract');
  return { id, digest };
}

async function approve(gov: string, id: bigint, digest: Uint8Array, signer: number) {
  const a = sign(signers[signer], digest, CTX_APPROVE);
  const r = await chain.invoke(operator, gov, 'approve', [
    xdr.ScVal.scvU64(xdr.Uint64.fromString(id.toString())),
    xdr.ScVal.scvU32(signer),
    approvalVal(a),
  ]);
  const status = scValToNative(r.returnValue!)[0];
  step(`signer ${signer} approves #${id} -> ${status}`, r.hash);
  return status as string;
}

async function expectFail(what: string, f: () => Promise<unknown>) {
  try {
    await f();
  } catch (e) {
    step(`${what}: rejected as expected`, undefined, String((e as Error).message).split('\n')[0].slice(0, 160));
    return;
  }
  throw new Error(`${what} unexpectedly succeeded`);
}

async function main() {
  await Promise.all([issuer, holder, operator].map((k) => chain.fund(k.publicKey())));
  step('funded issuer, holder and operator with friendbot');

  let r = await classic(issuer, [Operation.setOptions({ setFlags: (AuthRevocableFlag | AuthClawbackEnabledFlag) as 10 })]);
  step('issuer sets AUTH_REVOCABLE + AUTH_CLAWBACK_ENABLED', r.hash);
  r = await classic(holder, [Operation.changeTrust({ asset })]);
  step(`holder opens a ${code} trustline`, r.hash);

  let b = await chain.builder(operator.publicKey());
  r = await chain.submit(b.addOperation(Operation.createStellarAssetContract({ asset })).build(), [operator]);
  step(`deploy Stellar Asset Contract ${sacId}`, r.hash);

  const wasm = readFileSync(WASM);
  b = await chain.builder(operator.publicKey());
  r = await chain.submit(b.addOperation(Operation.uploadContractWasm({ wasm })).build(), [operator]);
  const wasmHash = scValToNative(r.returnValue!) as Buffer;
  step(`upload governor wasm ${toHex(wasmHash)}`, r.hash);

  b = await chain.builder(operator.publicKey());
  const deploy = Operation.createCustomContract({
    address: new Address(operator.publicKey()),
    wasmHash,
    salt: Buffer.from(crypto.getRandomValues(new Uint8Array(32))),
    constructorArgs: [new Address(sacId).toScVal(), signersVal(signers), xdr.ScVal.scvU32(2), policyVal(policy)],
  });
  r = await chain.submit(b.addOperation(deploy).build(), [operator]);
  const gov = Address.fromScVal(r.returnValue!).toString();
  step(`deploy governor ${gov} (2-of-3 ML-DSA-65)`, r.hash);

  r = await chain.invoke(issuer, sacId, 'set_admin', [new Address(gov).toScVal()]);
  step('issuer hands SAC admin to the governor', r.hash);
  r = await classic(issuer, [Operation.setOptions({ masterWeight: 0, lowThreshold: 1, medThreshold: 1, highThreshold: 1 })]);
  step('issuer locks its Ed25519 master key (weight 0)', r.hash);

  const isAdmin = scValToNative(await chain.view(gov, 'is_admin'));
  step(`governor.is_admin() = ${isAdmin}`);
  if (!isAdmin) throw new Error('governor is not admin');

  const mint: Action = { kind: 'Mint', to: holder.publicKey(), amount: 250_000n * 10_000_000n };
  const p = await propose(gov, 0, mint, 'Series A subscription, ref 2026-12-15');
  await approve(gov, p.id, p.digest, 2);
  const bal = scValToNative(await chain.view(sacId, 'balance', [new Address(holder.publicKey()).toScVal()]));
  step(`holder balance = ${Number(bal) / 1e7} ${code}`);

  await expectFail('issuer pays QBOND with its locked classic key', () =>
    classic(issuer, [Operation.payment({ destination: holder.publicKey(), asset, amount: '1' })]),
  );
  await expectFail('issuer calls SAC mint directly', () =>
    chain.invoke(issuer, sacId, 'mint', [new Address(holder.publicKey()).toScVal(), i128(1n)]),
  );
  const big: Action = { kind: 'Mint', to: holder.publicKey(), amount: 900_000n * 10_000_000n };
  const p2 = await propose(gov, 1, big, 'over the daily limit');
  await expectFail('2nd approval of a mint over the 24h limit', () => approve(gov, p2.id, p2.digest, 0));

  const freeze: Action = { kind: 'SetAuthorized', id: holder.publicKey(), authorized: false };
  const p3 = await propose(gov, 1, freeze, 'freeze: compliance case 7');
  await approve(gov, p3.id, p3.digest, 0);
  await expectFail('frozen holder transfers', () =>
    chain.invoke(holder, sacId, 'transfer', [
      new Address(holder.publicKey()).toScVal(),
      new Address(operator.publicKey()).toScVal(),
      i128(1n),
    ]),
  );

  const handover: Action = { kind: 'SetAdmin', admin: operator.publicKey() };
  const p4 = await propose(gov, 0, handover, 'attempted admin handover');
  const st = await approve(gov, p4.id, p4.digest, 1);
  step(`admin handover reached threshold, status ${st} (timelocked 48h)`);
  await expectFail('execute handover before the timelock', () =>
    chain.invoke(operator, gov, 'execute', [xdr.ScVal.scvU64(xdr.Uint64.fromString(p4.id.toString()))]),
  );

  const out = {
    network: 'testnet',
    at: new Date().toISOString(),
    asset: { code, issuer: issuer.publicKey(), sac: sacId },
    governor: gov,
    wasmHash: toHex(wasmHash),
    holder: holder.publicKey(),
    operator: operator.publicKey(),
    steps: log,
    // Secrets of throwaway testnet keys, kept only in the git-ignored output file.
    secrets: { operator: operator.secret(), holder: holder.secret(), signerSeeds: signers.map((s) => toHex(s.seed)) },
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(`\nwrote ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
