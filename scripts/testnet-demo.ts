// End-to-end testnet run: issue an asset, hand its SAC admin to a Ballast Governor
// (2-of-3 ML-DSA-65), lock the issuer's Ed25519 key, then govern the asset.
// Usage: npx tsx scripts/testnet-demo.ts [--wasm path] [--out file]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Address, Asset, Keypair, Operation, scValToNative } from '@stellar/stellar-sdk';
import { Chain } from '../lib/net.ts';
import { type Action, type Policy, i128, newSigner, toHex, describe } from '../lib/governor.ts';
import { GovernorClient } from '../lib/client.ts';
import * as deploy from '../lib/deploy.ts';

const arg = (name: string, dflt: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : dflt);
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
const signers = [newSigner(), newSigner(), newSigner()];
const DAY = 86_400n;
const UNIT = 10_000_000n;
const policy: Policy = {
  mintWindowSecs: DAY,
  mintWindowLimit: 1_000_000n * UNIT,
  supplyCap: 10_000_000n * UNIT,
  timelockSecs: 2n * DAY,
  proposalTtlSecs: 7n * DAY,
};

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

  step('issuer sets AUTH_REVOCABLE + AUTH_CLAWBACK_ENABLED', (await deploy.setIssuerFlags(chain, issuer, true)).hash);
  step(`holder opens a ${code} trustline`, (await deploy.openTrustline(chain, holder, asset)).hash);
  const sac = await deploy.deploySac(chain, operator, asset);
  step(`deploy Stellar Asset Contract ${sac.id}`, sac.hash);

  const up = await deploy.uploadWasm(chain, operator, readFileSync(WASM));
  step(`upload governor wasm ${up.wasmHash}`, up.hash);
  const g = await deploy.deployGovernor(chain, operator, up.wasmHash, sac.id, signers, 2, policy);
  step(`deploy governor ${g.id} (2-of-3 ML-DSA-65)`, g.hash);

  step('issuer hands SAC admin to the governor', (await deploy.handAdminToGovernor(chain, issuer, sac.id, g.id)).hash);
  const gov = new GovernorClient(chain, g.id);
  if (!(await gov.isAdmin())) throw new Error('governor is not admin');
  step('governor.is_admin() = true');
  step('issuer locks its Ed25519 master key (weight 0)', (await deploy.lockIssuer(chain, issuer)).hash);

  const propose = async (signer: number, action: Action, memo: string) => {
    const r = await gov.propose(operator, signer, signers[signer], action, memo);
    step(`signer ${signer} proposes #${r.id}: ${describe(action, code)}`, r.hash, 'digest matched contract');
    return r.id;
  };
  const approve = async (id: bigint, signer: number) => {
    const r = await gov.approve(operator, await gov.proposal(id), signer, signers[signer]);
    step(`signer ${signer} approves #${id} -> ${r.status}`, r.hash);
    return r.status;
  };

  const id0 = await propose(0, { kind: 'Mint', to: holder.publicKey(), amount: 250_000n * UNIT }, 'Series A subscription, ref 2026-12-15');
  await approve(id0, 2);
  const bal = scValToNative(await chain.view(sac.id, 'balance', [new Address(holder.publicKey()).toScVal()]));
  step(`holder balance = ${Number(bal) / 1e7} ${code}`);

  await expectFail('issuer pays QBOND with its locked classic key', async () => {
    const b = await chain.builder(issuer.publicKey());
    return chain.submit(b.addOperation(Operation.payment({ destination: holder.publicKey(), asset, amount: '1' })).build(), [issuer], false);
  });
  await expectFail('issuer calls SAC mint directly', () =>
    chain.invoke(issuer, sac.id, 'mint', [new Address(holder.publicKey()).toScVal(), i128(1n)]),
  );
  await expectFail('an account that is not the SAC admin calls mint', () =>
    chain.invoke(operator, sac.id, 'mint', [new Address(holder.publicKey()).toScVal(), i128(1n)]),
  );
  const id1 = await propose(1, { kind: 'Mint', to: holder.publicKey(), amount: 900_000n * UNIT }, 'over the daily limit');
  await expectFail('2nd approval of a mint over the 24h limit', () => approve(id1, 0));

  const id2 = await propose(1, { kind: 'SetAuthorized', id: holder.publicKey(), authorized: false }, 'freeze: compliance case 7');
  await approve(id2, 0);
  await expectFail('frozen holder transfers', () =>
    chain.invoke(holder, sac.id, 'transfer', [new Address(holder.publicKey()).toScVal(), new Address(operator.publicKey()).toScVal(), i128(1n)]),
  );

  // Operational actions cannot be vetoed by another signer, only withdrawn by their proposer.
  const idU = await propose(1, { kind: 'SetAuthorized', id: holder.publicKey(), authorized: true }, 'unfreeze (withdrawn below)');
  await expectFail(`signer 2 cancels #${idU}, proposed by signer 1`, async () => gov.cancel(operator, await gov.proposal(idU), 2, signers[2]));
  step(`signer 1 withdraws its own #${idU}`, (await gov.cancel(operator, await gov.proposal(idU), 1, signers[1])).hash);

  const id3 = await propose(0, { kind: 'SetAdmin', admin: operator.publicKey() }, 'attempted admin handover');
  const st = await approve(id3, 1);
  step(`admin handover reached threshold, status ${st} (timelocked 48h)`);
  await expectFail('execute handover before the timelock', () => gov.execute(operator, id3));
  // Any single signer can veto a pending control change; this also keeps the demo asset governed.
  step(`signer 2 vetoes #${id3}`, (await gov.cancel(operator, await gov.proposal(id3), 2, signers[2])).hash);
  await expectFail('execute the vetoed handover', () => gov.execute(operator, id3));

  const out = {
    network: 'testnet',
    at: new Date().toISOString(),
    asset: { code, issuer: issuer.publicKey(), sac: sac.id },
    governor: g.id,
    wasmHash: up.wasmHash,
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
