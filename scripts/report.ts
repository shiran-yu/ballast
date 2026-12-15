// Print the Issuer Control Report for one asset.
// Usage: npx tsx scripts/report.ts CODE ISSUER [--testnet] [--json]
import { MAINNET, Reporter, TESTNET_REPORT } from '../lib/report.ts';

const [code, issuer] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!code || !issuer) {
  console.error('usage: report.ts CODE ISSUER [--testnet] [--json]');
  process.exit(2);
}
const net = process.argv.includes('--testnet') ? TESTNET_REPORT : MAINNET;
const r = await new Reporter(net).report(code, issuer);
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(r, null, 2));
} else {
  console.log(`${r.asset.code} on ${r.network}  (${r.homeDomain ?? 'no home domain'}, ${r.holders ?? '?'} holders)`);
  console.log(`verdict: ${r.level}  ${r.headline}${r.quantumExposed ? '  [quantum-exposed]' : ''}`);
  console.log(`SAC ${r.sac.deployed ? `deployed, admin: ${r.sac.admin?.summary ?? '?'} ${r.sac.admin?.address ?? ''}` : 'not deployed'}`);
  for (const p of r.powers) {
    const who = p.holders.map((h) => `${h.role}: ${h.summary}`).join('; ') || '-';
    console.log(`  ${p.enabled ? 'YES' : 'no '} ${p.label.padEnd(28)} ${who}   (${p.note})`);
  }
}
