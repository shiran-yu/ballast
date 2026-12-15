import { useEffect, useMemo, useState } from 'react';
import type { Level, Report } from '../../lib/report.ts';
import { LEVELS, LEVEL_ORDER, Verdict, fmtInt, shortAddr } from '../ui.tsx';
import { go } from '../router.ts';

interface Row {
  code: string;
  issuer: string;
  rank: number;
  domain?: string;
  report?: Report;
  error?: string;
}

interface Scan {
  at: string;
  ledger?: number;
  summary: {
    scanned: number;
    levels: Record<Level, number>;
    mintable: number;
    singleKeyMint: number;
    quantumExposed: number;
    holders: { scanned: number; quantumExposed: number; singleKeyMint: number };
    sacDeployed: number;
    sacAdminNotIssuer: number;
    sacAdminContract: number;
  };
  assets: Row[];
}

function who(r: Report, id: string): string {
  const p = r.powers.find((x) => x.id === id)!;
  if (!p.enabled) return '–';
  return p.holders.map((h) => (h.governor ? `${h.governor.threshold}-of-${h.governor.signers} ML-DSA` : h.kind === 'contract' ? 'contract' : h.summary)).join(' + ');
}

export function Network() {
  const [scan, setScan] = useState<Scan>();
  const [err, setErr] = useState<string>();
  const [q, setQ] = useState('');
  const [level, setLevel] = useState<Level | ''>('');
  const [lookup, setLookup] = useState('');

  useEffect(() => {
    fetch('mainnet-scan.json')
      .then((r) => r.json())
      .then(setScan)
      .catch((e) => setErr(String(e)));
  }, []);

  const rows = useMemo(() => {
    const all = (scan?.assets ?? []).filter((a) => a.report);
    return all.filter(
      (a) =>
        (!level || a.report!.level === level) &&
        (!q || `${a.code} ${a.domain ?? ''} ${a.issuer}`.toLowerCase().includes(q.toLowerCase())),
    );
  }, [scan, q, level]);

  if (err) return <p className="fail">Could not load the scan: {err}</p>;
  if (!scan) return <p className="muted">Loading the mainnet snapshot…</p>;
  const s = scan.summary;
  const date = new Date(scan.at).toISOString().slice(0, 10);

  const openLookup = () => {
    const m = lookup.trim().match(/^([A-Za-z0-9]{1,12})[\s:-]+(G[A-Z2-7]{55})$/);
    if (m) go(`/asset/public/${m[1]}/${m[2]}`);
  };

  return (
    <>
      <section className="hero">
        <div className="big">
          {s.singleKeyMint} of the {s.scanned} top-rated issued Stellar assets can be minted with one Ed25519 key.
        </div>
        <p className="lede">
          In {s.quantumExposed}, at least one power can be used with classical keys alone, which a large quantum computer could forge. None is under a
          post-quantum governor Ballast recognises. Ballast shows who can mint, freeze, claw back or change every asset, and rehearses moving that
          power behind k-of-n ML-DSA signers on testnet.
        </p>
        <small>
          Mainnet snapshot, ledger {fmtInt(scan.ledger)}, {date}. Ranking: StellarExpert rating. Findings: Horizon account state and Stellar RPC,
          re-checked live when you open an asset.
        </small>
      </section>

      <div className="stats">
        <div>
          <div className="n">{s.mintable}</div>
          <small>assets where someone can still create supply</small>
        </div>
        <div>
          <div className="n">{fmtInt(s.holders.singleKeyMint)}</div>
          <small>holdings (summed per asset) of assets one key can mint</small>
        </div>
        <div>
          <div className="n">{s.sacAdminContract}</div>
          <small>assets whose SAC admin is already a contract</small>
        </div>
        <div>
          <div className="n">{s.levels['pq-governed'] ?? 0}</div>
          <small>under post-quantum control</small>
        </div>
      </div>

      <h2>Who controls the top {s.scanned}</h2>
      <div className="bar" role="img" aria-label="Breakdown of control levels">
        {LEVEL_ORDER.filter((l) => s.levels[l]).map((l) => (
          <span key={l} className={LEVELS[l].tone} style={{ flex: s.levels[l] }} title={`${LEVELS[l].word}: ${s.levels[l]}`} />
        ))}
      </div>
      <div className="legend">
        {LEVEL_ORDER.filter((l) => s.levels[l] || l === 'pq-governed').map((l) => (
          <button key={l} onClick={() => setLevel(level === l ? '' : l)} style={{ border: 'none', padding: 0, background: 'none', outline: level === l ? '1px solid var(--accent)' : undefined }}>
            <Verdict level={l} /> <span className="muted">{s.levels[l] ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="row" style={{ margin: '24px 0 8px' }}>
        <input placeholder="Filter by code, domain or issuer" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} />
        {level && <button onClick={() => setLevel('')}>Clear filter: {LEVELS[level].word}</button>}
      </div>
      <table>
        <thead>
          <tr>
            <th className="num">#</th>
            <th>Asset</th>
            <th className="num">Holders</th>
            <th>Verdict</th>
            <th>Can mint</th>
            <th className="hide-sm">Can freeze</th>
            <th className="hide-sm">Can claw back</th>
            <th className="hide-sm">SAC admin</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => {
            const r = a.report!;
            return (
              <tr key={`${a.code}-${a.issuer}`} className="click" onClick={() => go(`/asset/public/${a.code}/${a.issuer}`)}>
                <td className="num muted">{a.rank}</td>
                <td>
                  <strong>{a.code}</strong> <small>{a.domain ?? shortAddr(a.issuer)}</small>
                </td>
                <td className="num">{fmtInt(r.holders)}</td>
                <td>
                  <Verdict level={r.level} />
                </td>
                <td>{who(r, 'mint')}</td>
                <td className="hide-sm">{who(r, 'freeze')}</td>
                <td className="hide-sm">{who(r, 'clawback')}</td>
                <td className="hide-sm">
                  {!r.sac.deployed ? <span className="muted">not deployed</span> : r.sac.adminIsIssuer ? 'issuer' : r.sac.admin?.kind ?? '–'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!rows.length && <p className="muted">No asset matches.</p>}

      <div className="section">
        <h3>Check any asset</h3>
        <div className="row">
          <input className="wide" style={{ flex: 1 }} placeholder="CODE GISSUER…  e.g. USDC GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" value={lookup} onChange={(e) => setLookup(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && openLookup()} />
          <button className="primary" onClick={openLookup}>
            Report
          </button>
        </div>
        <small>Mainnet. Testnet assets: open a report from the governor console or the migration wizard.</small>
      </div>
    </>
  );
}
