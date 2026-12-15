// Print the Issuer Control Report for one asset.
// Usage: npm run report -- CODE ISSUER [--testnet] [--json] [--fail-on LEVELS]
// Native lumens: npm run report -- XLM native (or XLM alone).
// --fail-on single-key,multisig (or quantum-exposed): exit 3 when the verdict matches, for CI gates.
import { StrKey } from '@stellar/stellar-sdk';
import { MAINNET, Reporter, TESTNET_REPORT, isNative } from '../lib/report.ts';

const args = process.argv.slice(2);
const FAIL_ON = ['single-key', 'multisig', 'custom-contract', 'pq-governed', 'fixed', 'no-issuer', 'quantum-exposed', 'no-asset'];
const failOnAt = args.findIndex((a) => a === '--fail-on' || a.startsWith('--fail-on='));
const failOnRaw = failOnAt < 0 ? '' : args[failOnAt].includes('=') ? args[failOnAt].split('=')[1] : (args[failOnAt + 1] ?? '');
const failOn = failOnRaw.split(',').filter(Boolean);
const valueAt = failOnAt >= 0 && !args[failOnAt].includes('=') ? failOnAt + 1 : -1;
const [code, given] = args.filter((a, i) => !a.startsWith('--') && i !== valueAt);
const issuer = code && isNative(code, given) ? 'native' : given;
const unknown = failOn.filter((f) => !FAIL_ON.includes(f));
if (unknown.length) console.error(`unknown --fail-on value: ${unknown.join(', ')} (use ${FAIL_ON.join(', ')})`);
if (!code || !issuer || (failOnAt >= 0 && !failOn.length) || unknown.length) {
  console.error(`usage: npm run report -- CODE ISSUER (or XLM native) [--testnet] [--json] [--fail-on ${FAIL_ON.join(',')}]`);
  process.exit(2);
}
// Exit codes: 2 bad input, 1 network or RPC failure, 3 a --fail-on match.
if (issuer !== 'native' && !StrKey.isValidEd25519PublicKey(issuer)) {
  console.error(`not an issuer address: ${issuer}`);
  process.exit(2);
}
const net = process.argv.includes('--testnet') ? TESTNET_REPORT : MAINNET;
const r = await new Reporter(net).report(code, issuer).catch((e: unknown) => {
  console.error(`could not build the report: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(r, null, 2));
} else {
  console.log(r.native ? `XLM (native) on ${r.network}` : `${r.asset.code} on ${r.network}  (${r.homeDomain ?? 'no home domain'}, ${r.holders ?? '?'} holder${r.holders === 1 ? '' : 's'})`);
  if (!r.exists) console.log(`no such asset: no trustline or contract for ${code} issued by ${issuer}; the verdict describes the account only`);
  console.log(`verdict: ${r.level}  ${r.headline}${r.quantumExposed ? '  [quantum-exposed]' : ''}`);
  for (const note of r.notes ?? []) console.log(`note: ${note}`);
  console.log(`SAC ${r.sac.deployed ? (r.native ? `deployed, no admin ${r.asset.contract}` : `deployed, admin: ${r.sac.admin?.summary ?? '?'} ${r.sac.admin?.address ?? ''}`) : 'not deployed'}`);
  const ins = r.sac.admin?.inspection;
  if (ins) {
    const change = ins.codeOwner ? 'code can be replaced by its code owner' : `exports upgrade: ${ins.upgradeable ? 'yes' : 'no'}`;
    console.log(`  admin code ${ins.codeHash}  ${change}  ${ins.functions.length} functions`);
    for (const role of ins.codeOwner ? [ins.codeOwner, ...ins.roles] : ins.roles) {
      const keys = role.kind === 'contract' ? 'contract' : role.quantumExposed ? 'classical' : 'not classical-only';
      console.log(`    ${role.name.padEnd(18)} ${role.address}  ${role.summary} [${keys}]`);
    }
  } else if (r.sac.admin?.kind === 'contract' && !r.sac.admin.governor) {
    console.log('  admin contract not inspected (read failed or no Wasm)');
  }
  for (const p of r.powers) {
    const who = p.holders.map((h) => `${h.role}: ${h.summary}`).join('; ') || '-';
    console.log(`  ${p.enabled ? 'YES' : 'no '} ${p.label.padEnd(28)} ${who}   (${p.note})`);
  }
}

const failed = failOn.filter((f) => f === r.level || (f === 'quantum-exposed' && r.quantumExposed) || (f === 'no-asset' && !r.exists));
if (failed.length) {
  console.error(`fail-on matched: ${failed.join(', ')}`);
  process.exit(3);
}
