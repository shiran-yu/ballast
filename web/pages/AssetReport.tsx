import { useEffect, useState } from 'react';
import { MAINNET, Reporter, TESTNET_REPORT, type Authority, type Report, type RoleHolder } from '../../lib/report.ts';
import { Addr, Verdict, errText, fmtDur, fmtInt, headlineBody } from '../ui.tsx';
import { go } from '../router.ts';
import { migrationPlan, type PlanStep } from '../../lib/plan.ts';

const STEP: Record<PlanStep['state'], [string, string, string]> = {
  done: ['good', '✓', 'Done'],
  ready: ['neutral', '○', 'To do'],
  note: ['warn', '!', 'Check'],
  blocked: ['crit', '✕', 'Blocked'],
};

function Holder({ a, explorer }: { a: Authority; explorer: string }) {
  return (
    <div>
      <div>
        {a.role}: {a.summary}
      </div>
      <small>
        <Addr a={a.address} explorer={explorer} />
        {a.threshold !== undefined && ` · threshold ${a.threshold}`}
        {a.quantumExposed ? ' · classical (quantum-exposed)' : a.governor ? ' · ML-DSA-65 (FIPS 204)' : ''}
      </small>
    </div>
  );
}

/** Key family of a role holder: [tone, glyph, word]. */
function roleKeys(r: RoleHolder): [string, string, string] {
  if (r.kind === 'contract') return r.summary.includes('ballast-governor') ? ['good', '✓', 'ML-DSA-65 contract'] : ['neutral', '?', 'Contract'];
  if (r.quantumExposed) return ['warn', '!', 'Classical'];
  return r.minKeys === 0 ? ['neutral', '○', 'Locked'] : ['neutral', '○', 'Not Ed25519 alone'];
}

/** What the admin contract's spec and role getters show; facts only, nothing about what a role may do. */
function AdminContract({ a, explorer }: { a: Authority; explorer: string }) {
  const i = a.inspection!;
  const classical = i.upgradeable ? i.roles.filter((r) => r.kind !== 'contract' && r.quantumExposed) : [];
  return (
    <section className="section">
      <h3>Admin contract</h3>
      <p className="small">
        Code{' '}
        <a className="mono" href={`${explorer}/contract/${a.address}`} target="_blank" rel="noreferrer" title={i.codeHash}>
          {i.codeHash.slice(0, 12)}…
        </a>
        {' · '}exports an upgrade function: <strong>{i.upgradeable ? 'yes' : 'no'}</strong>
        {i.sharedWith ? ` · same code as ${i.sharedWith} other scanned asset${i.sharedWith > 1 ? 's' : ''}` : ''}
      </p>
      {i.roles.length ? (
        <table>
          <thead>
            <tr>
              <th style={{ width: '20%' }}>Role getter</th>
              <th style={{ width: '22%' }}>Holder</th>
              <th>Keys</th>
              <th style={{ width: '22%' }}>Kind</th>
            </tr>
          </thead>
          <tbody>
            {i.roles.map((r) => {
              const [tone, glyph, word] = roleKeys(r);
              return (
                <tr key={r.name}>
                  <td className="mono">{r.name}</td>
                  <td>
                    <Addr a={r.address} explorer={explorer} />
                  </td>
                  <td>{r.summary}</td>
                  <td>
                    <span className={`status ${tone}`}>
                      <span className="g" aria-hidden>
                        {glyph}
                      </span>
                      {word}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="muted small">No zero-argument getter named like owner, admin, pauser or minter returns an address.</p>
      )}
      {classical.length > 0 && (
        <p className="note small">
          {classical.map((r, k) => (
            <span key={r.name}>
              {k ? '; ' : ''}
              {k ? 'role' : 'Role'} <span className="mono">{r.name.replace(/^get_/, '')}</span> is held by {r.summary} (
              <Addr a={r.address} explorer={explorer} />)
            </span>
          ))}
          , all classical Ed25519. What {classical.length > 1 ? 'these roles' : 'that role'} can do is decided by the contract's code, which exports an upgrade function.
        </p>
      )}
      <details>
        <summary className="small">Exported functions ({i.functions.length})</summary>
        <p className="mono small">{i.functions.join(', ')}</p>
      </details>
      <p className="muted small">
        Read from the contract's spec; role getters are called read-only. Holder contracts are not inspected further.
      </p>
    </section>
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

  // Badge and API file exist only for assets in the published snapshot; checking avoids a 404.
  const [published, setPublished] = useState(false);
  useEffect(() => {
    setPublished(false);
    if (net !== 'public') return;
    fetch('api/v1/index.json')
      .then((x) => x.json())
      .then((j: { assets: { code: string; issuer: string }[] }) => setPublished(j.assets.some((a) => a.code === code && a.issuer === issuer)))
      .catch(() => {});
  }, [net, code, issuer]);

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
            <div className="big">
              <Verdict level={r.level} />
            </div>
            <p className="lede">{headlineBody(r.headline, r.level)}.</p>
            <small>
              Live at ledger {fmtInt(r.ledger)}, {new Date(r.at).toISOString().slice(0, 16).replace('T', ' ')} UTC. {fmtInt(r.holders)} holders (accounts and contracts).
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
                    <span className={`status ${p.enabled ? 'warn' : 'neutral'}`}>
                      <span className="g" aria-hidden>
                        {p.enabled ? '!' : '○'}
                      </span>
                      {p.enabled ? 'Yes' : 'No'}
                    </span>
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
                <p className="muted">The issuer account was merged. Anyone can recreate it, and its original Ed25519 key then signs alone again.</p>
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
                      Policy: mint limit {(Number(r.sac.admin.governor.policy.mintWindowLimit) / 1e7).toLocaleString('en-US')} per {fmtDur(Number(r.sac.admin.governor.policy.mintWindowSecs))},
                      supply cap {(Number(r.sac.admin.governor.policy.supplyCap) / 1e7).toLocaleString('en-US')}, timelock {fmtDur(Number(r.sac.admin.governor.policy.timelockSecs))}.
                    </small>
                  )}
                </>
              ) : (
                <p className="muted">Not deployed. Anyone may deploy it; its admin would start as the issuer.</p>
              )}
            </div>
          </div>

          {r.sac.admin?.inspection && <AdminContract a={r.sac.admin} explorer={n.explorer} />}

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
          {published && (
            <p className="small">
              <img src={`badges/${code}-${issuer}.svg`} alt="" height={20} style={{ verticalAlign: 'middle' }} />{' '}
              <a href={`api/v1/assets/${code}-${issuer}.json`}>This asset in the Ballast API</a> · <a href="#/integrate">Badges and endpoints</a>
            </p>
          )}

          {r.level !== 'pq-governed' && r.level !== 'fixed' && (
            <>
              <h2>Migration plan for this asset</h2>
              <p className="muted small" style={{ maxWidth: 820 }}>
                The steps that would put these powers behind a Ballast Governor, and who has to sign each one today. Not automated on mainnet: the
                governor is unaudited, and the lock is irreversible.
              </p>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: '4%' }}>#</th>
                    <th style={{ width: '30%' }}>Step</th>
                    <th style={{ width: '10%' }}>State</th>
                    <th style={{ width: '22%' }}>Signed by</th>
                    <th className="hide-sm">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {migrationPlan(r).map((s, i) => (
                    <tr key={s.title}>
                      <td className="mono">{i + 1}</td>
                      <td>{s.title}</td>
                      <td>
                        <span className={`status ${STEP[s.state][0]}`}>
                          <span className="g">{STEP[s.state][1]}</span>
                          {STEP[s.state][2]}
                        </span>
                      </td>
                      <td className="small">{s.signer}</td>
                      <td className="hide-sm small">{s.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p style={{ marginTop: 12 }}>
                <button className="primary" onClick={() => go('/migrate')}>
                  Rehearse the migration on testnet
                </button>
              </p>
            </>
          )}
        </>
      )}
    </>
  );
}
