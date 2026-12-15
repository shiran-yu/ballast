import { useEffect, useRef, useState } from 'react';
import { MAINNET, Reporter, TESTNET_REPORT, isNative, type Authority, type Report, type RoleHolder } from '../../lib/report.ts';
import { Addr, Verdict, errText, fmtInt, headlineBody, policyLine } from '../ui.tsx';
import { go } from '../router.ts';
import { migrationPlan, prepare, type PlanStep, type Prepared } from '../../lib/plan.ts';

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
  // A CAP-85 code owner is listed first, like a role.
  const rows = i.codeOwner ? [i.codeOwner, ...i.roles] : i.roles;
  const classical = i.upgradeable ? rows.filter((r) => r.kind !== 'contract' && r.quantumExposed) : [];
  return (
    <section className="section">
      <h3>Admin contract</h3>
      <p className="small">
        Code{' '}
        <a className="mono" href={`${explorer}/contract/${a.address}`} target="_blank" rel="noreferrer" title={i.codeHash}>
          {i.codeHash.slice(0, 12)}…
        </a>
        {' · '}
        {i.codeOwner ? (
          <strong>code can be replaced by its code owner (CAP-85 reference)</strong>
        ) : (
          <>
            exports an upgrade function: <strong>{i.upgradeable ? 'yes' : 'no'}</strong>
          </>
        )}
        {i.sharedWith ? ` · same code as ${i.sharedWith} other scanned asset${i.sharedWith > 1 ? 's' : ''}` : ''}
      </p>
      {rows.length ? (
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
            {rows.map((r) => {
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
          , all classical Ed25519. What {classical.length > 1 ? 'these roles' : 'that role'} can do is decided by the contract's code, {i.codeOwner ? 'which can be replaced by its code owner' : 'which exports an upgrade function'}.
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

/** One migration step; "Prepare" shows its unsigned envelope or CLI lines. Nothing is signed or sent. */
function StepRow({ r, s, i }: { r: Report; s: PlanStep; i: number }) {
  const [open, setOpen] = useState(false);
  const [out, setOut] = useState<Prepared>();
  const [err, setErr] = useState<string>();
  const [copied, setCopied] = useState(false);
  // Only the latest request may fill the panel.
  const latest = useRef(0);
  const load = () => {
    const k = ++latest.current;
    setOut(undefined);
    setErr(undefined);
    setCopied(false);
    prepare(r, s).then(
      (x) => k === latest.current && setOut(x),
      (e) => k === latest.current && setErr(errText(e)),
    );
  };
  const panel = `prepare-${s.id}`;
  const copy = (text: string) => navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {});
  const [tone, glyph, word] = STEP[s.state];
  return (
    <>
      <tr>
        <td className="mono">{i + 1}</td>
        <td>
          {s.title}
          {s.prepare && (
            <div style={{ marginTop: 4 }}>
              <button
                aria-expanded={open}
                aria-controls={panel}
                onClick={() => {
                  if (!open) load();
                  setOpen(!open);
                }}
              >
                {open ? 'Hide' : 'Prepare'}
              </button>
            </div>
          )}
        </td>
        <td>
          <span className={`status ${tone}`}>
            <span className="g">{glyph}</span>
            {word}
          </span>
        </td>
        <td className="small">{s.signer}</td>
        <td className="hide-sm small">{s.detail}</td>
      </tr>
      {open && (
        <tr id={panel}>
          <td colSpan={5}>
            <p className="note small">
              <strong>Unsigned. Review in your own wallet before signing; Ballast never sees keys.</strong>
            </p>
            {err && (
              <p className="fail">
                Could not prepare this step: {err} <button onClick={load}>Retry</button>
              </p>
            )}
            {!out && !err && <p className="muted small">Reading the issuer’s current sequence number from Horizon…</p>}
            {out?.kind === 'xdr' && (
              <>
                <p className="small">
                  Transaction envelope (XDR) from the issuer <Addr a={r.asset.issuer} explorer={netExplorer(r)} />, sequence {(BigInt(out.sequence) + 1n).toString()}, fee
                  1,000 stroops per operation, valid for one hour, {r.network === 'testnet' ? 'testnet' : 'mainnet'}. Built from the account as it is now, not from the
                  report.
                </p>
                <code className="snippet" tabIndex={0} aria-label="Unsigned transaction envelope, base64 XDR">
                  {out.xdr}
                </code>
                <p className="row" style={{ marginTop: 8 }}>
                  <button onClick={() => copy(out.xdr)}>Copy XDR</button>
                  <a href={out.lab} target="_blank" rel="noreferrer">
                    Review and sign in Stellar Laboratory
                  </a>
                  <span role="status" className="small">
                    {copied ? 'Copied' : ''}
                  </span>
                </p>
              </>
            )}
            {out?.kind === 'cli' && (
              <>
                <p className="small">
                  Soroban steps need simulation, so they run from the stellar CLI (v30). <code>--sign-with-lab</code> opens Stellar Laboratory for the
                  signature; <code>--sign-with-ledger</code> also works. Replace each &lt;PLACEHOLDER&gt; first.
                </p>
                {/* Wrapped, so a long command cannot widen the table past the page. */}
                <pre className="code" tabIndex={0} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {out.lines.join('\n')}
                </pre>
                <p className="row">
                  <button onClick={() => copy(out.lines.join('\n'))}>Copy commands</button>
                  <span role="status" className="small">
                    {copied ? 'Copied' : ''}
                  </span>
                </p>
              </>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

const netExplorer = (r: Report) => (r.network === 'testnet' ? TESTNET_REPORT : MAINNET).explorer;

export function AssetReport({ net, code, issuer }: { net: string; code: string; issuer: string }) {
  if (net !== 'public' && net !== 'testnet') return <p className="fail">Unknown network “{net}”: use public or testnet in the address.</p>;
  return <AssetReportView net={net} code={code} issuer={issuer} />;
}

function AssetReportView({ net, code, issuer }: { net: string; code: string; issuer: string }) {
  const n = net === 'testnet' ? TESTNET_REPORT : MAINNET;
  const [r, setR] = useState<Report>();
  const [err, setErr] = useState<string>();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    // An older request must not overwrite the report of a newer route.
    let live = true;
    setR(undefined);
    setErr(undefined);
    new Reporter(n)
      .report(code, issuer)
      .then((x) => live && setR(x))
      .catch((e) => live && setErr(errText(e)));
    return () => {
      live = false;
    };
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
          {isNative(code, issuer) ? 'native asset, no issuer' : <>issuer <Addr a={issuer} explorer={n.explorer} /></>} · {n.name === 'public' ? 'mainnet' : 'testnet'}
        </div>
        {err && (
          <p className="fail">
            Could not build the report: {err} <button onClick={() => setTick(tick + 1)}>Retry</button>
          </p>
        )}
        {!r && !err && <p className="muted">Reading the issuer account and the asset contract live…</p>}
        {r && (
          <>
            {r.exists === false && (
              <p className="note">
                No such asset: no trustline or contract for <strong>{code}</strong> issued by <Addr a={issuer} explorer={n.explorer} />; the issuer facts below
                describe the account only.
              </p>
            )}
            {r.exists === false && <small>Verdict for the issuer account, not for an asset:</small>}
            <div className="big">
              <Verdict level={r.level} headline={r.headline} />
            </div>
            <p className="lede">{headlineBody(r.headline, r.level)}.</p>
            <small>
              Live at ledger {fmtInt(r.ledger)}, {new Date(r.at).toISOString().slice(0, 16).replace('T', ' ')} UTC.
              {!r.native && ` ${fmtInt(r.holders)} holder${r.holders === 1 ? '' : 's'} (accounts and contracts).`}
            </small>
          </>
        )}
      </section>

      {r && (
        <>
          <h2>{r.exists === false ? 'Powers the issuer account would hold' : 'Powers over this asset'}</h2>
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
          {r.notes?.map((t) => (
            <p key={t} className="note small" style={{ maxWidth: 820 }}>
              {t}
            </p>
          ))}

          <div className="grid2">
            <div>
              <h3>Issuer account keys</h3>
              {r.native ? (
                <p className="muted">Native lumens have no issuer account, so no keys or flags.</p>
              ) : r.issuer.kind === 'missing' ? (
                <p className="muted">The issuer account is not on the ledger (merged, or never created). Anyone can create it, and its own Ed25519 key then signs alone.</p>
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
                  {r.native && <p>The native asset contract has no admin.</p>}
                  {r.sac.admin && (
                    <p>
                      Admin: {r.sac.adminIsIssuer ? 'the issuer account' : <Holder a={r.sac.admin} explorer={n.explorer} />}
                    </p>
                  )}
                  {r.sac.admin?.governor && (
                    <small>
                      Policy: {policyLine(r.sac.admin.governor.policy)}.
                      {r.network === 'testnet' && (
                        <>
                          {' '}
                          <a href={`#/govern/${r.sac.admin.address}`}>Open this governor in the console</a>
                        </>
                      )}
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

          {r.exists !== false && r.level !== 'pq-governed' && r.level !== 'fixed' && (
            <>
              <h2>Migration plan for this asset</h2>
              <p className="muted small" style={{ maxWidth: 820 }}>
                The steps that would put these powers behind a Ballast Governor, and who has to sign each one today. Not automated on mainnet: the
                governor is unaudited, and the lock is irreversible. <em>Prepare</em> builds a step for the signers’ own wallet; Ballast signs and sends
                nothing.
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
                    <StepRow key={s.id} r={r} s={s} i={i} />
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
