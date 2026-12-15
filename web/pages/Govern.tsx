import { useCallback, useEffect, useMemo, useState } from 'react';
import { Address, scValToNative } from '@stellar/stellar-sdk';
import { Chain } from '../../lib/net.ts';
import { GovernorClient, type GovConfig, type GovProposal, type MintState } from '../../lib/client.ts';
import { type Action, TIMELOCKED, describe, fingerprint, formatAmount, fromHex, parseAmount, signerFromSeed } from '../../lib/governor.ts';
import { Addr, Tx, errText, shortAddr } from '../ui.tsx';
import { feePayer, heldKeys, loadGovs, rememberSeed } from '../keys.ts';
import { go } from '../router.ts';

const chain = new Chain();
const EX = chain.net.explorer;

type Kind = Action['kind'];

export function Govern({ id }: { id?: string }) {
  const [input, setInput] = useState(id ?? '');
  const govs = loadGovs();
  if (!id) {
    const known = Object.values(govs).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return (
      <>
        <h1>Governor console</h1>
        <p className="muted">Open a Ballast Governor on testnet to see its signers, policy and proposals, and to act as a signer whose key this browser holds.</p>
        <div className="row" style={{ margin: '16px 0' }}>
          <input style={{ flex: 1 }} placeholder="Governor contract ID (C…)" value={input} onChange={(e) => setInput(e.target.value.trim())} />
          <button className="primary" disabled={!GovernorClient.addressOk(input)} onClick={() => go(`/govern/${input}`)}>
            Open
          </button>
        </div>
        {known.length > 0 && (
          <>
            <h3>Governors created in this browser</h3>
            <table>
              <tbody>
                {known.map((g) => (
                  <tr key={g.id} className="click" onClick={() => go(`/govern/${g.id}`)}>
                    <td>
                      <strong>{g.code}</strong>
                    </td>
                    <td className="mono">{g.id}</td>
                    <td className="small">{new Date(g.createdAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        <p>
          No governor yet? <a href="#/migrate">Run the migration wizard</a>; it creates one in about a minute.
        </p>
      </>
    );
  }
  return <Console id={id} />;
}

interface State {
  cfg: GovConfig;
  mint: MintState;
  admin: boolean;
  proposals: GovProposal[];
  symbol: string;
  now: number;
}

function Console({ id }: { id: string }) {
  const gov = useMemo(() => new GovernorClient(chain, id), [id]);
  const [st, setSt] = useState<State>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [last, setLast] = useState<{ msg: string; hash?: string; fail?: boolean }>();
  const [tick, setTick] = useState(0);
  const meta = loadGovs()[id];

  const refresh = useCallback(async () => {
    try {
      const cfg = await gov.config();
      const [mint, admin, proposals, sym, ledger] = await Promise.all([
        gov.mintState(),
        gov.isAdmin(),
        gov.proposals(20),
        chain.view(cfg.asset, 'symbol').then((v) => String(scValToNative(v))).catch(() => meta?.code ?? 'units'),
        chain.server.getLatestLedger(),
      ]);
      // Ledger close time is the clock the contract uses.
      const now = Number((ledger as { closeTime?: string }).closeTime ?? Math.floor(Date.now() / 1000));
      setSt({ cfg, mint, admin, proposals, symbol: sym.split(':')[0], now });
      setErr(undefined);
    } catch (e) {
      setErr(errText(e));
    }
  }, [gov]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15_000);
    return () => clearInterval(t);
  }, [refresh, tick]);

  const keys = st ? heldKeys(meta, st.cfg.signers.map((s) => !!s.ed25519Pk)) : [];

  async function act(label: string, f: () => Promise<{ hash?: string }>) {
    setBusy(label);
    setLast(undefined);
    try {
      const r = await f();
      setLast({ msg: `${label}: done`, hash: r.hash });
    } catch (e) {
      setLast({ msg: `${label}: ${errText(e)}`, fail: true });
    } finally {
      setBusy(undefined);
      setTick((t) => t + 1);
    }
  }

  if (err && !st) return <p className="fail">Could not read governor {shortAddr(id)}: {err}</p>;
  if (!st) return <p className="muted">Reading governor {shortAddr(id)} on testnet…</p>;
  const { cfg, mint } = st;
  const sym = st.symbol;
  const windowEnd = mint.windowStart + Number(cfg.policy.mintWindowSecs);
  const used = st.now >= windowEnd ? 0n : mint.mintedInWindow;
  const pct = Number((used * 1000n) / (cfg.policy.mintWindowLimit || 1n)) / 10;

  return (
    <>
      <p className="small">
        <a href="#/govern">Governor console</a> / {sym}
      </p>
      <section className="hero">
        <h1>
          {sym} governor <span className="mono small">{id}</span>
        </h1>
        <div className="row">
          {st.admin ? (
            <span className="status good">
              <span className="g">✓</span>Admin of the asset contract <Addr a={cfg.asset} explorer={EX} kind="contract" />
            </span>
          ) : (
            <span className="status crit">
              <span className="g">!</span>Not the admin of <Addr a={cfg.asset} explorer={EX} kind="contract" />
            </span>
          )}
          {meta?.issuer && (
            <a href={`#/asset/testnet/${sym}/${meta.issuer}`}>Control report for {sym}</a>
          )}
        </div>
      </section>

      <div className="stats">
        <div>
          <div className="n">
            {cfg.threshold} of {cfg.signers.length}
          </div>
          <small>ML-DSA-65 approvals needed</small>
        </div>
        <div>
          <div className="n">{formatAmount(used)}</div>
          <small>
            minted this window of {formatAmount(cfg.policy.mintWindowLimit)} ({pct.toFixed(1)}%)
          </small>
          <div className="meter">
            <span style={{ width: `${Math.min(pct, 100)}%` }} />
          </div>
        </div>
        <div>
          <div className="n">{formatAmount(mint.netIssued)}</div>
          <small>net issued of cap {formatAmount(cfg.policy.supplyCap)}</small>
        </div>
        <div>
          <div className="n">{fmtDur(Number(cfg.policy.timelockSecs))}</div>
          <small>timelock on admin, policy and signer changes</small>
        </div>
      </div>

      {last && (
        <p className={last.fail ? 'fail' : 'note'}>
          {last.msg} <Tx hash={last.hash} explorer={EX} />
        </p>
      )}
      {busy && <p className="note">{busy}… signing with ML-DSA-65 in this browser and submitting to testnet.</p>}

      <div className="grid2">
        <Signers cfg={cfg} keys={keys} id={id} onChange={() => setTick((t) => t + 1)} />
        <NewProposal
          sym={sym}
          keys={keys}
          defaultTo={meta?.holder}
          busy={!!busy}
          onSubmit={(slot, action, memo) =>
            act(`Propose: ${describe(action, sym)}`, async () => gov.propose(await feePayer(chain), slot, keys[slot]!, action, memo))
          }
        />
      </div>

      <h2>Proposals</h2>
      {st.proposals.length === 0 && <p className="muted">No proposals yet.</p>}
      <table>
        <thead>
          <tr>
            <th className="num">#</th>
            <th>Action</th>
            <th>Approvals</th>
            <th>Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {st.proposals.map((p) => {
            const timelocked = TIMELOCKED.includes(p.action.kind);
            const eta = p.approvedAt + Number(cfg.policy.timelockSecs);
            const stale = p.epoch !== cfg.epoch;
            const canExec = p.status === 'Approved' && !stale && st.now >= eta;
            return (
              <tr key={String(p.id)}>
                <td className="num muted">{String(p.id)}</td>
                <td>
                  <div>{describe(p.action, sym)}</div>
                  <small>{p.memo}</small>
                </td>
                <td>
                  <span className="chips">
                    {cfg.signers.map((_, i) => (
                      <span key={i} className={`chip ${p.approvals.includes(i) ? 'on' : ''}`} title={p.approvals.includes(i) ? 'approved' : 'not yet'}>
                        {i}
                      </span>
                    ))}
                  </span>{' '}
                  <small>
                    {p.approvals.length}/{cfg.threshold}
                  </small>
                </td>
                <td>
                  <span className={`status ${p.status === 'Executed' ? 'good' : p.status === 'Cancelled' ? 'neutral' : 'warn'}`}>{stale && p.status !== 'Executed' ? 'Stale' : p.status}</span>
                  {p.status === 'Approved' && timelocked && st.now < eta && <div className="small">executable in {fmtDur(eta - st.now)}</div>}
                </td>
                <td>
                  <div className="row" style={{ gap: 8 }}>
                    {p.status === 'Pending' &&
                      !stale &&
                      keys.map((k, i) =>
                        k && !p.approvals.includes(i) ? (
                          <button key={i} disabled={!!busy} onClick={() => act(`Approve #${p.id} as signer ${i}`, async () => gov.approve(await feePayer(chain), p.id, i, k))}>
                            Approve as {i}
                          </button>
                        ) : null,
                      )}
                    {canExec && (
                      <button className="primary" disabled={!!busy} onClick={() => act(`Execute #${p.id}`, async () => gov.execute(await feePayer(chain), p.id))}>
                        Execute
                      </button>
                    )}
                    {(p.status === 'Pending' || p.status === 'Approved') &&
                      !stale &&
                      (() => {
                        const i = keys.findIndex(Boolean);
                        return i >= 0 ? (
                          <button disabled={!!busy} onClick={() => act(`Veto #${p.id} as signer ${i}`, async () => gov.cancel(await feePayer(chain), p.id, i, keys[i]!))}>
                            Veto
                          </button>
                        ) : null;
                      })()}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <small>
        Every approval is a FIPS 204 ML-DSA-65 signature over sha256 of the proposal's XDR, bound to this network, this governor, the signer set and the
        proposal number. The browser computes that digest itself and refuses to sign if the contract's own <code>digest()</code> differs.
      </small>
    </>
  );
}

function Signers({ cfg, keys, id, onChange }: { cfg: GovConfig; keys: (ReturnType<typeof signerFromSeed> | undefined)[]; id: string; onChange: () => void }) {
  const [seed, setSeed] = useState('');
  const [msg, setMsg] = useState<string>();
  const load = () => {
    try {
      const s = fromHex(seed);
      for (let i = 0; i < cfg.signers.length; i++) {
        const k = signerFromSeed(s, !!cfg.signers[i].ed25519Pk);
        if (fingerprint(k.mlDsaPk) === fingerprint(cfg.signers[i].mlDsaPk)) {
          rememberSeed(id, i, s);
          setSeed('');
          setMsg(`Loaded signer ${i}.`);
          onChange();
          return;
        }
      }
      setMsg('That seed is not one of this governor’s signers.');
    } catch {
      setMsg('Paste the 64-hex-character seed.');
    }
  };
  return (
    <div>
      <h3>Signers</h3>
      <table>
        <tbody>
          {cfg.signers.map((s, i) => (
            <tr key={i}>
              <td className="mono">{i}</td>
              <td className="mono" title="sha256 of the ML-DSA-65 public key">
                {fingerprint(s.mlDsaPk)}
              </td>
              <td>{s.ed25519Pk ? 'ML-DSA-65 + Ed25519' : 'ML-DSA-65'}</td>
              <td>{keys[i] ? <span className="status good">key in this browser</span> : <span className="muted">elsewhere</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 8 }}>
        <input style={{ flex: 1 }} placeholder="Load a signer seed (hex)" value={seed} onChange={(e) => setSeed(e.target.value)} />
        <button onClick={load} disabled={!seed}>
          Load
        </button>
      </div>
      {msg && <small>{msg}</small>}
    </div>
  );
}

function NewProposal({
  sym,
  keys,
  defaultTo,
  busy,
  onSubmit,
}: {
  sym: string;
  keys: (ReturnType<typeof signerFromSeed> | undefined)[];
  defaultTo?: string;
  busy: boolean;
  onSubmit: (slot: number, a: Action, memo: string) => void;
}) {
  const held = keys.map((k, i) => (k ? i : -1)).filter((i) => i >= 0);
  const [slot, setSlot] = useState(held[0] ?? 0);
  const [kind, setKind] = useState<Kind>('Mint');
  const [addr, setAddr] = useState(defaultTo ?? '');
  const [amount, setAmount] = useState('1000');
  const [memo, setMemo] = useState('');
  const [bad, setBad] = useState<string>();

  const build = (): Action => {
    if (!GovernorClient.addressOk(addr)) throw new Error('Enter a valid G… or C… address');
    switch (kind) {
      case 'Mint':
        return { kind, to: addr, amount: parseAmount(amount) };
      case 'Clawback':
        return { kind, from: addr, amount: parseAmount(amount) };
      case 'SetAuthorized':
        return { kind, id: addr, authorized: false };
      case 'SetAdmin':
        return { kind, admin: new Address(addr).toString() };
      default:
        throw new Error('not offered here');
    }
  };

  if (!held.length)
    return (
      <div>
        <h3>New proposal</h3>
        <p className="muted">This browser holds no signer key for this governor. Load a seed to propose or approve.</p>
      </div>
    );
  return (
    <div>
      <h3>New proposal</h3>
      <div style={{ display: 'grid', gap: 8 }}>
        <label>
          Action
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            <option value="Mint">Mint</option>
            <option value="SetAuthorized">Freeze a holder</option>
            <option value="Clawback">Claw back</option>
            <option value="SetAdmin">Hand admin to another address (timelocked)</option>
          </select>
        </label>
        <label>
          {kind === 'Mint' ? 'Recipient' : kind === 'SetAdmin' ? 'New admin' : 'Holder'}
          <input className="wide mono" value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="G… or C…" />
        </label>
        {(kind === 'Mint' || kind === 'Clawback') && (
          <label>
            Amount ({sym})
            <input value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
        )}
        <label>
          Memo (signed, stored on chain)
          <input className="wide" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="e.g. subscription ref 2026-12-15" />
        </label>
        <label>
          Propose as signer
          <select value={slot} onChange={(e) => setSlot(Number(e.target.value))}>
            {held.map((i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        </label>
        <div>
          <button
            className="primary"
            disabled={busy}
            onClick={() => {
              try {
                setBad(undefined);
                onSubmit(slot, build(), memo);
              } catch (e) {
                setBad((e as Error).message);
              }
            }}
          >
            Sign and propose
          </button>
        </div>
        {bad && <p className="fail">{bad}</p>}
      </div>
    </div>
  );
}

function fmtDur(s: number): string {
  if (s <= 0) return 'now';
  if (s < 120) return `${s} s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
