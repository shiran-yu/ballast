import { useEffect, useState } from 'react';
import type { ApiAsset, ApiIndex, ApiRecord } from '../../lib/api.ts';
import { BADGE } from '../../lib/api.ts';
import type { Level } from '../../lib/report.ts';
import { LEVEL_ORDER, Verdict, fmtInt } from '../ui.tsx';

// Preferred examples; any asset of the same level stands in if a rescan drops them.
const EXAMPLE_PICKS: { level: Level; code: string; issuer: string }[] = [
  { level: 'single-key', code: 'XRP', issuer: 'GBXRPL45NPHCVMFFAYZVUVFFVKSIZ362ZXFP7I2ETNQ3QKZMFLPRDTD5' },
  { level: 'fixed', code: 'AQUA', issuer: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA' },
];
const BADGE_KEYS = [
  'XRP-GBXRPL45NPHCVMFFAYZVUVFFVKSIZ362ZXFP7I2ETNQ3QKZMFLPRDTD5',
  'USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  'USDT0-GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q',
  'AQUA-GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA',
];

const MEANING: Record<Level, string> = {
  'single-key': 'One classical key can create supply or change controls.',
  multisig: 'Several classical keys must sign together.',
  'custom-contract': 'A contract holds the power; its code decides. Review it.',
  'pq-governed': 'Every active power sits behind a Ballast Governor with ML-DSA-65 signers.',
  fixed: 'No key or contract can mint, freeze, claw back or change the rules.',
  'no-issuer': 'The issuer account was merged; its key could recreate it.',
};

const key = (a: { code: string; issuer: string }) => `${a.code}-${a.issuer}`;
const abs = (path: string) => new URL(path, location.href.split('#')[0]).href;

function pick(index: ApiIndex, p: (typeof EXAMPLE_PICKS)[number]): ApiRecord | undefined {
  return index.assets.find((a) => a.code === p.code && a.issuer === p.issuer) ?? index.assets.find((a) => a.level === p.level);
}

function Example({ rec }: { rec: ApiRecord }) {
  const path = `api/v1/assets/${key(rec)}.json`;
  const [body, setBody] = useState<ApiAsset>();
  const [err, setErr] = useState<string>();
  useEffect(() => {
    fetch(path)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setBody)
      .catch((e) => setErr(String((e as Error).message ?? e)));
  }, [path]);
  return (
    // minWidth 0 keeps long JSON lines from widening the grid column.
    <div style={{ minWidth: 0 }}>
      <h3>
        {rec.code} <Verdict level={rec.level} />
      </h3>
      <p className="small" style={{ wordBreak: 'break-all' }}>
        <a href={path}>{path}</a>
      </p>
      {err ? (
        <p className="fail">Could not load {path}: {err}</p>
      ) : body ? (
        <pre className="code" tabIndex={0} aria-label={`Response for ${rec.code}`}>
          {JSON.stringify(body, null, 2)}
        </pre>
      ) : (
        <p className="muted">Loading…</p>
      )}
    </div>
  );
}

export function Integrate() {
  const [index, setIndex] = useState<ApiIndex>();
  const [err, setErr] = useState<string>();
  useEffect(() => {
    fetch('api/v1/index.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setIndex)
      .catch((e) => setErr(String((e as Error).message ?? e)));
  }, []);

  const examples = index ? EXAMPLE_PICKS.map((p) => pick(index, p)).filter((r): r is ApiRecord => !!r) : [];
  const badges = index ? BADGE_KEYS.map((k) => index.assets.find((a) => key(a) === k)).filter((r): r is ApiRecord => !!r) : [];
  const snapshot = index ? new Date(index.snapshot.at).toISOString().slice(0, 10) : '';
  const ledgers = index?.snapshot.ledgers;

  return (
    <>
      <section className="hero">
        <h1 className="big">For integrators</h1>
        <p className="lede">
          The network snapshot on this site is also published as static JSON and as a badge, so other products can show who controls a Stellar asset
          without running Ballast.
        </p>
      </section>

      <h2>Who it is for</h2>
      <table>
        <tbody>
          <tr>
            <td>Wallets</td>
            <td>Warn before a user adds a trustline to an asset one key can mint.</td>
          </tr>
          <tr>
            <td>Exchanges and listing teams</td>
            <td>Record, during due diligence, who can create supply, freeze, claw back or change the rules, with links to the ledger data.</td>
          </tr>
          <tr>
            <td>Explorers</td>
            <td>Show the control level next to an asset page.</td>
          </tr>
          <tr>
            <td>Issuers</td>
            <td>Embed a badge that shows your setup, and link to the live report anyone can re-check.</td>
          </tr>
        </tbody>
      </table>

      <h2>Endpoints</h2>
      <p>Paths are relative to wherever this site is hosted. No key, no rate limit beyond your host's.</p>
      <table>
        <thead>
          <tr>
            <th>Path</th>
            <th>Returns</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>api/v1/index.json</code>
            </td>
            <td>Snapshot time, ledger range and one compact row per asset, sorted by code then issuer.</td>
          </tr>
          <tr>
            <td>
              <code>api/v1/assets/&#123;CODE&#125;-&#123;ISSUER&#125;.json</code>
            </td>
            <td>The same row for one asset, plus evidence links and the path of its live report. 404 if the asset is not in the snapshot.</td>
          </tr>
          <tr>
            <td>
              <code>badges/&#123;CODE&#125;-&#123;ISSUER&#125;.svg</code>
            </td>
            <td>A flat badge: "issuer control" and the level word.</td>
          </tr>
        </tbody>
      </table>
      <p className="small">
        On this host: <code>{abs('api/v1/index.json')}</code>
      </p>

      <h3>Levels</h3>
      <table>
        <thead>
          <tr>
            <th>
              <code>level</code>
            </th>
            <th className="hide-sm">Verdict</th>
            <th>Badge word</th>
            <th>Meaning</th>
          </tr>
        </thead>
        <tbody>
          {LEVEL_ORDER.map((l) => (
            <tr key={l}>
              <td>
                <code>{l}</code>
              </td>
              <td className="hide-sm">
                <Verdict level={l} />
              </td>
              <td>{BADGE[l].word}</td>
              <td>{MEANING[l]}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>A wallet check in five lines</h3>
      <pre className="code" tabIndex={0} aria-label="Wallet snippet">{`const r = await fetch(\`\${BALLAST}/api/v1/assets/\${code}-\${issuer}.json\`);
if (r.ok) {
  const a = await r.json();
  if (a.level === 'single-key') warn(a.headline); // e.g. "One Ed25519 key (…) can create supply, freeze holders and change the rules"
} // 404: not in the snapshot; link to the live report instead`}</pre>

      <h2>Live examples</h2>
      {err && <p className="fail">Could not load api/v1/index.json: {err}</p>}
      {!index && !err && <p className="muted">Loading the published index…</p>}
      {index && (
        <>
          <p className="small">
            Snapshot {snapshot}, {fmtInt(index.count)} assets
            {ledgers ? `, mainnet ledgers ${fmtInt(ledgers[0])}–${fmtInt(ledgers[1])}` : ''}. Fetched from this host just now.
          </p>
          <div className="grid2">
            {examples.map((rec) => (
              <Example key={key(rec)} rec={rec} />
            ))}
          </div>
        </>
      )}

      <h2>Badges</h2>
      {index && (
        <table>
          <thead>
            <tr>
              <th>Badge</th>
              <th>Asset</th>
              <th>Markdown</th>
              <th className="hide-sm">HTML</th>
            </tr>
          </thead>
          <tbody>
            {badges.map((rec) => {
              const img = abs(`badges/${key(rec)}.svg`);
              const report = abs(`#/asset/public/${rec.code}/${rec.issuer}`);
              const alt = `issuer control: ${BADGE[rec.level].word}`;
              return (
                <tr key={key(rec)}>
                  <td>
                    <img src={`badges/${key(rec)}.svg`} alt={alt} height={20} />
                  </td>
                  <td>
                    <strong>{rec.code}</strong>
                  </td>
                  <td>
                    <code className="snippet">{`[![${alt}](${img})](${report})`}</code>
                  </td>
                  <td className="hide-sm">
                    <code className="snippet">{`<a href="${report}"><img src="${img}" alt="${alt}" height="20"></a>`}</code>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <div className="note">
        The JSON and badges are a static snapshot: they change only when the scan is re-run and the site is rebuilt. The live report at{' '}
        <code>#/asset/public/&#123;CODE&#125;/&#123;ISSUER&#125;</code> recomputes everything in your browser from Horizon and Stellar RPC, so check it
        before acting on a snapshot that may be out of date.
      </div>
    </>
  );
}
