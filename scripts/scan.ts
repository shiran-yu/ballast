// Scan the top-rated Stellar mainnet assets and write the Issuer Control Report for each.
// Only the ranking comes from the public StellarExpert API (its market-cap figures are not used:
// they are unreliable for thin assets); every control finding and holder count comes from
// Horizon and Stellar RPC through lib/report.ts.
// Usage: npx tsx scripts/scan.ts [--top 100] [--out public/mainnet-scan.json]
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Reporter, type Report, soloEd25519 } from '../lib/report.ts';

const arg = (n: string, d: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const TOP = Number(arg('--top', '100'));
const OUT = arg('--out', 'public/mainnet-scan.json');

interface Ranked {
  code: string;
  issuer: string;
  rank: number;
  domain?: string;
}

async function ranking(n: number): Promise<Ranked[]> {
  const out: Ranked[] = [];
  let url = `https://api.stellar.expert/explorer/public/asset?sort=rating&order=desc&limit=50`;
  while (out.length < n) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`stellar.expert ${r.status}`);
    const j = await r.json();
    const recs = j._embedded.records as { asset: string; domain?: string }[];
    if (!recs.length) break;
    for (const rec of recs) {
      const [code, issuer] = rec.asset.split('-');
      if (!issuer) continue; // XLM
      out.push({ code, issuer, rank: out.length + 1, domain: rec.domain });
    }
    url = `https://api.stellar.expert${j._links.next.href}`;
  }
  return out.slice(0, n);
}

async function pool<T, R>(items: T[], k: number, f: (t: T) => Promise<R>): Promise<R[]> {
  const res: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: k }, async () => {
      while (i < items.length) {
        const j = i++;
        res[j] = await f(items[j]);
      }
    }),
  );
  return res;
}

const reporter = new Reporter();
const ranked = await ranking(TOP);
console.log(`scanning ${ranked.length} assets`);
const rows = await pool(ranked, 2, async (a) => {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const rep = await reporter.report(a.code, a.issuer);
      process.stdout.write('.');
      return { ...a, report: rep };
    } catch (e) {
      if (attempt === 5) return { ...a, error: String((e as Error).message) };
      // Public RPCs rate-limit (429): back off exponentially.
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
    }
  }
  return { ...a, error: 'unreachable' };
});
console.log();

const ok = rows.filter((r): r is Ranked & { report: Report } => 'report' in r && !!r.report);
const by = (l: string) => ok.filter((r) => r.report.level === l);
const holders = (rs: { report: Report }[]) => rs.reduce((s, r) => s + (r.report.holders ?? 0), 0);
const mintable = ok.filter((r) => r.report.powers[0].enabled);
// "One Ed25519 key can create supply": a hash-preimage or pre-authorised transaction signer acting alone is not counted.
const singleKeyMint = mintable.filter((r) => r.report.powers[0].holders.some(soloEd25519));
// quantumExposed: some active power can be used with classical keys alone.
const exposed = ok.filter((r) => r.report.quantumExposed);
// allClassical: every active power rests only on classical accounts (no contract path at all).
const allClassical = exposed.filter((r) => r.report.powers.filter((p) => p.enabled).every((p) => p.holders.every((h) => h.kind === 'account')));
const ledgers = ok.map((r) => r.report.ledger ?? 0).filter(Boolean);
const contractAdmins = ok.map((r) => r.report.sac.admin).filter((a) => a?.kind === 'contract');
const adminCode = (h?: string) => contractAdmins.filter((a) => h && a?.wasmHash === h).length;
// Each inspection notes how many other scanned assets have an admin running the same code.
for (const a of contractAdmins) if (a?.inspection) a.inspection.sharedWith = adminCode(a.wasmHash) - 1;
const summary = {
  scanned: ok.length,
  failed: rows.length - ok.length,
  levels: Object.fromEntries(['single-key', 'multisig', 'custom-contract', 'pq-governed', 'fixed', 'no-issuer'].map((l) => [l, by(l).length])),
  mintable: mintable.length,
  // Freeze possible now, or once the issuer turns on a flag it still controls.
  freezable: ok.filter((r) => r.report.powers.find((p) => p.id === 'freeze')?.enabled).length,
  // AUTH_CLAWBACK_ENABLED set on the issuer (applies to trustlines opened after it).
  clawbackEnabled: ok.filter((r) => r.report.flags.clawbackEnabled).length,
  // Multisig verdicts whose SAC admin is also a custom contract (a recognised governor is not counted).
  multisigCustomAdmin: by('multisig').filter((r) => r.report.sac.admin?.kind === 'contract' && !r.report.sac.admin.governor).length,
  singleKeyMint: singleKeyMint.length,
  quantumExposed: exposed.length,
  allClassical: allClassical.length,
  // Holder counts are summed per asset: an account holding two assets counts twice.
  holders: { scanned: holders(ok), quantumExposed: holders(exposed), singleKeyMint: holders(singleKeyMint) },
  sacDeployed: ok.filter((r) => r.report.sac.deployed).length,
  sacAdminNotIssuer: ok.filter((r) => r.report.sac.deployed && r.report.sac.adminIsIssuer === false).length,
  // Subset of the above whose admin is a contract (a G... account admin is not counted).
  sacAdminContract: ok.filter((r) => r.report.sac.deployed && r.report.sac.admin?.kind === 'contract').length,
  // Contract admins whose code can change: an upgrade entry point, or a CAP-85 code owner (an uninspected admin is not counted).
  adminContractsUpgradeable: contractAdmins.filter((a) => a?.inspection?.upgradeable).length,
  // Distinct Wasm hashes among contract admins (an admin whose code could not be read is not counted).
  adminCodebases: new Set(contractAdmins.map((a) => a?.wasmHash).filter(Boolean)).size,
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(
  OUT,
  JSON.stringify(
    {
      at: new Date().toISOString(),
      ledger: ok[0]?.report.ledger,
      ledgers: [Math.min(...ledgers), Math.max(...ledgers)],
      source: { ranking: 'StellarExpert public API, sort=rating', control: 'Horizon + Stellar RPC (mainnet)' },
      summary,
      assets: rows,
    },
    null,
    1,
  ),
);
console.log(JSON.stringify(summary, null, 2));
console.log(`wrote ${OUT}`);
