// Recapture the README screenshots from a running build (after a rescan or a redeploy).
// Usage: npm run build && npx vite preview --port 4199 &  then  npx tsx scripts/screenshots.ts [base-url]
// Needs a Chromium for Playwright (npx playwright install chromium).
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:4199/';
const { governor } = JSON.parse(readFileSync('deployments/testnet.json', 'utf8'));
const shots: [string, string, string][] = [
  ['#/', 'docs/network.png', 'table tbody tr'],
  ['#/asset/public/XRP/GBXRPL45NPHCVMFFAYZVUVFFVKSIZ362ZXFP7I2ETNQ3QKZMFLPRDTD5', 'docs/asset-report.png', 'text=Powers over this asset'],
  [`#/govern/${governor}`, 'docs/governor.png', 'text=Open control changes, text=Proposals'],
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
for (const [hash, out, ready] of shots) {
  await page.goto(base + hash);
  await page.locator(ready.split(', ').at(-1)!).first().waitFor({ timeout: 45_000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out });
  console.log('wrote', out);
}
await browser.close();
