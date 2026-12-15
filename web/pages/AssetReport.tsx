import { useEffect, useState } from 'react';
import { MAINNET, Reporter, TESTNET_REPORT, type Authority, type Report } from '../../lib/report.ts';
import { Addr, Verdict, errText, fmtInt } from '../ui.tsx';
import { go } from '../router.ts';

function Holder({ a, explorer }: { a: Authority; explorer: string }) {
  return (
    <div>
      <div>
        {a.role}: <strong>{a.summary}</strong>
      </div>
      <small>
        <Addr a={a.address} explorer={explorer} />
        {a.threshold !== undefined && ` · threshold ${a.threshold}`}
        {a.quantumExposed ? ' · classical (quantum-exposed)' : a.governor ? ' · ML-DSA-65 (FIPS 204)' : ''}
      </small>
    </div>
  );
}

export function AssetReport({ net, code, issuer }: { net: string; code: string; issuer: string }) {
  const n = net === 'testnet' ? TESTNET_REPORT : MAINNET;
  const [r, setR] = useState<Report>();
  const [err, setErr] = useState<string>();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    setR(undefined);
    setErr(undefined);
    new Reporter(n)
      .report(code, issuer)
      .then(setR)
      .catch((e) => setErr(errText(e)));
  }, [net, code, issuer, tick]);

  return (
    <>
      <p className="small">
        <a href="#/">Network report</a> / {code}
      </p>
      <section className="hero">
        <h1>
          {code} <span className="muted">{r?.homeDomain ?? ''}</span>
        </h1>
        <div className="small mono">
          issuer <Addr a={issuer} explorer={n.explorer} /> · {n.name === 'public' ? 'mainnet' : 'testnet'}
        </div>
        {err && (
          <p className="fail">
            Could not build the report: {err} <button onClick={() => setTick(tick + 1)}>Retry</button>
          </p>
        )}
        {!r && !err && <p className="muted">Reading the issuer account and the asset contract live…</p>}
        {r && (
          <>
            <div className="big" style={{ fontSize: 'var(--fs-3)', marginTop: 8 }}>
              <Verdict level={r.level} />
            </div>
            <p className="lede">{r.headline}.</p>
            <small>
              Live at ledger {fmtInt(r.ledger)}, {new Date(r.at).toLocaleString()}. {fmtInt(r.holders)} holders (accounts and contracts).
            </small>
          </>
        )}
      </section>

      {r && (
        <>
          <h2>Powers over this asset</h2>
          <table>
            <thead>
              <tr>
                <th style={{ width: '22%' }}>Power</th>
                <th style={{ width: '8%' }}>Possible</th>
                <th>Who holds it</th>
                <th className="hide-sm" style={{ width: '28%' }}>
                  Why
                </th>
              </tr>
            </thead>
            <tbody>
              {r.powers.map((p) => (
                <tr key={p.id}>
                  <td>{p.label}</td>
                  <td>
                    <span className={`status ${p.enabled ? 'warn' : 'neutral'}`}>{p.enabled ? 'Yes' : 'No'}</span>
                  </td>
                  <td>{p.enabled ? p.holders.map((h) => <Holder key={h.address + h.role} a={h} explorer={n.explorer} />) : <span className="muted">nobody</span>}</td>
                  <td className="hide-sm small">{p.note}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="grid2">
            <div>
              <h3>Issuer account keys</h3>
              {r.issuer.kind === 'missing' ? (
                <p className="muted">The issuer account no longer exists.</p>
              ) : r.issuer.keys.length ? (
                <table>
                  <thead>
                    <tr>
                      <th>Key</th>
                      <th>Type</th>
                      <th className="num">Weight</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.issuer.keys.map((k) => (
                      <tr key={k.key}>
                        <td className="mono">{k.key.slice(0, 8)}…</td>
                        <td>{k.type.replace(/_/g, ' ')}</td>
                        <td className="num">{k.weight}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p>No key carries weight: the issuer account is locked.</p>
              )}
              <small>
                Flags: {Object.entries(r.flags).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none'}
              </small>
            </div>
            <div>
              <h3>Stellar Asset Contract</h3>
              {r.sac.deployed ? (
                <>
                  <p>
                    Deployed: <Addr a={r.asset.contract} explorer={n.explorer} kind="contract" />
                  </p>
                  {r.sac.admin && (
                    <p>
                      Admin: {r.sac.adminIsIssuer ? 'the issuer account' : <Holder a={r.sac.admin} explorer={n.explorer} />}
                    </p>
                  )}
                  {r.sac.admin?.governor && (
                    <small>
                      Policy: mint limit {(Number(r.sac.admin.governor.policy.mintWindowLimit) / 1e7).toLocaleString()} per {Number(r.sac.admin.governor.policy.mintWindowSecs) / 3600} h,
                      supply cap {(Number(r.sac.admin.governor.policy.supplyCap) / 1e7).toLocaleString()}, timelock {Number(r.sac.admin.governor.policy.timelockSecs) / 60} min.
                    </small>
                  )}
                </>
              ) : (
                <p className="muted">Not deployed. Anyone may deploy it; its admin would start as the issuer.</p>
              )}
            </div>
          </div>

          <h3>Evidence</h3>
          <ul>
            {r.evidence.map((e) => (
              <li key={e.url}>
                <a href={e.url} target="_blank" rel="noreferrer">
                  {e.label}
                </a>
              </li>
            ))}
          </ul>

          {r.level !== 'pq-governed' && r.level !== 'fixed' && r.level !== 'no-issuer' && (
            <div className="note">
              <p>
                <strong>Move this control behind post-quantum keys.</strong> The issuer hands the SAC admin to a Ballast Governor (k-of-n ML-DSA-65,
                mint limits, timelocked changes), checks it, then sets its own key weight to 0.
              </p>
              <button className="primary" onClick={() => go('/migrate')}>
                Rehearse the migration on testnet
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
