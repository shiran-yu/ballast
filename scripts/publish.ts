// Publish the static integrator API and badges from the mainnet snapshot.
// Output is a pure function of the scan file, so a rerun on the same scan changes nothing.
// Usage: npx tsx scripts/publish.ts [--scan public/mainnet-scan.json] [--out public]
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ScanFile, assetKey, badgeSvg, toApiAsset, toApiIndex } from '../lib/api.ts';

const arg = (n: string, d: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const SCAN = arg('--scan', 'public/mainnet-scan.json');
const OUT = arg('--out', 'public');

const scan = JSON.parse(readFileSync(SCAN, 'utf8')) as ScanFile;
const api = join(OUT, 'api', 'v1');
const badges = join(OUT, 'badges');
// Start clean so assets that left the scan do not keep stale files.
rmSync(api, { recursive: true, force: true });
rmSync(badges, { recursive: true, force: true });
mkdirSync(join(api, 'assets'), { recursive: true });
mkdirSync(badges, { recursive: true });

const json = (v: unknown) => JSON.stringify(v, null, 1) + '\n';
writeFileSync(join(api, 'index.json'), json(toApiIndex(scan)));
let n = 0;
for (const a of scan.assets) {
  if (!a.report) continue;
  const key = assetKey(a.report.asset.code, a.report.asset.issuer);
  writeFileSync(join(api, 'assets', `${key}.json`), json(toApiAsset(a.report, scan.at)));
  writeFileSync(join(badges, `${key}.svg`), badgeSvg(a.report.level));
  n++;
}
console.log(`wrote ${api}/index.json, ${n} asset files and ${n} badges (${scan.assets.length - n} failed rows skipped)`);
