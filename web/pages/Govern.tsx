import { useCallback, useEffect, useMemo, useState } from 'react';
import { Address, StrKey, scValToNative } from '@stellar/stellar-sdk';
import { Chain } from '../../lib/net.ts';
import { GovernorClient, type BundleKind, type GovConfig, type GovProposal, type MintState, type ProposalRow } from '../../lib/client.ts';
import {
  type Action,
  type Approval,
  type Policy,
  type SignerKey,
  type SignerPub,
  TIMELOCKED,
  describe,
  fingerprint,
  formatAmount,
  fromHex,
  newSigner,
  parseAmount,
  sameSigner,
  signerFromSeed,
  toHex,
} from '../../lib/governor.ts';
import { type ActionDetail, type DetailContext, type Mark, actionDetail } from '../../lib/detail.ts';
import { type Bundle, checkBundle, checkTarget, decodeBundle, encodeBundle, makeBundle, splitBundles, submitBlocker } from '../../lib/bundle.ts';
import { MAX_SIGNERS, type PolicyForm, checkThresholds, field, parsePolicy, parseSignerPub } from '../../lib/validate.ts';
import { governor as REFERENCE_GOVERNOR } from '../../deployments/testnet.json';
import { Addr, Tx, errText, fmtDur, shortAddr } from '../ui.tsx';
import { feePayer, heldKeys, loadGovs, rememberSeed } from '../keys.ts';
import { go } from '../router.ts';
import { BALLAST_WASM } from '../../lib/report.ts';

const chain = new Chain();
const EX = chain.net.explorer;

type Choice = 'Mint' | 'Freeze' | 'Unfreeze' | 'Clawback' | 'SetAdmin' | 'SetPolicy' | 'SetSigners';
const NEEDS_ADDR: Choice[] = ['Mint', 'Freeze', 'Unfreeze', 'Clawback', 'SetAdmin'];
const TIMELOCKED_CHOICES: Choice[] = ['SetAdmin', 'SetPolicy', 'SetSigners'];

/** Compare a proposal with the current settings only while it can still change them. */
const detailCtx = (p: GovProposal, cfg: GovConfig, code: string): DetailContext =>
  p.epoch === cfg.epoch && p.status !== 'Executed' ? { code, current: cfg } : { code };

const MARKS: Record<Mark, { g: string; tone: string; word: string }> = {
  added: { g: '+', tone: 'good', word: 'added' },
  removed: { g: '−', tone: 'crit', word: 'removed' },
  changed: { g: '~', tone: 'warn', word: 'Ed25519 key changes' },
  kept: { g: '=', tone: 'neutral', word: 'kept' },
};

const wrap = { overflowWrap: 'anywhere', wordBreak: 'break-all' } as const;

/** Every fact of an action, addresses and keys in full: what a signature covers. */
function Detail({ a, ctx }: { a: Action; ctx: DetailContext }) {
  const d: ActionDetail = actionDetail(a, ctx);
  const compared = !!ctx.current;
  return (
    <div className="detail">
      <table className="facts">
        <tbody>
          {d.facts.map((f) => (
            <tr key={f.label}>
              <td className="small">{f.label}</td>
              <td className={f.mono ? 'mono' : undefined} style={f.mono ? wrap : undefined}>
                {f.was !== undefined && f.was !== f.value && <span className="muted">{f.was} → </span>}
                {f.value}
                {f.was !== undefined && f.was === f.value && <span className="muted"> (unchanged)</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {d.signers && (
        <table>
          <thead>
            <tr>
              <th className="num">New #</th>
              <th>{compared ? 'Against the current set' : 'Change'}</th>
              <th>Keys: ML-DSA-65 fingerprint; Ed25519 (hybrid)</th>
            </tr>
          </thead>
          <tbody>
            {d.signers.map((s) => {
              const m = s.mark && MARKS[s.mark];
              return (
                <tr key={`${s.fingerprint}:${s.index ?? 'x'}`}>
                  <td className="num mono">{s.index ?? '–'}</td>
                  <td>
                    {m ? (
                      <span className={`status ${m.tone}`}>
                        <span className="g" aria-hidden>
                          {m.g}
                        </span>
                        {m.word}
                        {s.was !== undefined && s.mark !== 'removed' && s.was !== s.index ? `, was #${s.was}` : ''}
                        {s.mark === 'removed' ? ` (#${s.was})` : ''}
                      </span>
                    ) : (
                      <span className="muted">not compared</span>
                    )}
                  </td>
                  <td className="mono" style={wrap}>
                    <div title="first 16 hex of sha256 of the ML-DSA-65 public key">ML-DSA {s.fingerprint}</div>
                    <div>
                      Ed25519 {s.mark === 'changed' && <span className="muted">{s.ed25519Was ?? 'none'} → </span>}
                      {s.ed25519 ?? <span className="muted">none</span>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {(a.kind === 'SetSigners' || a.kind === 'SetPolicy') && !compared && (
        <small>Not compared with the current settings: this proposal has executed or the signer set has changed since.</small>
      )}
    </div>
  );
}

/**
 * Who in this browser may cancel an open proposal under governor v0.4.0: its proposer may withdraw it
 * while it is pending, whatever it is; a control change, pending or approved, can also be vetoed by any
 * signer the change keeps. A mint, freeze or clawback has no veto.
 */
function canceller(p: GovProposal, cfg: GovConfig, held: number[]): { slot: number; label: string } | { reason: string } | undefined {
  if (!held.length) return undefined;
  if (p.status === 'Pending' && held.includes(p.proposer)) return { slot: p.proposer, label: 'Withdraw' };
  if (!TIMELOCKED.includes(p.action.kind)) return p.proposer >= 0 ? { reason: `Only signer ${p.proposer}, who proposed it, can withdraw it.` } : undefined;
  const a = p.action;
  const kept = held.filter((i) => a.kind !== 'SetSigners' || a.signers.some((n) => sameSigner(n, cfg.signers[i])));
  if (kept.length) return { slot: kept[0], label: `Veto as ${kept[0]}` };
  return {
    reason:
      p.status === 'Approved'
        ? 'Approved, and it removes or replaces every signer held here, so none of them can veto it.'
        : 'This change removes or replaces every signer held here, so only its proposer can withdraw it.',
  };
}

export function Govern({ id }: { id?: string }) {
  const [input, setInput] = useState(id ?? '');
  const govs = loadGovs();
  if (!id) {
    const known = Object.values(govs).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return (
      <>
        <h1>Governor console</h1>
        <p className="muted">Open a Ballast Governor on testnet to see its signers, policy and proposals, and to act as a signer whose key this browser holds.</p>
        <div className="note row">
          <button className="primary" onClick={() => go(`/govern/${REFERENCE_GOVERNOR}`)}>
            Open the reference governor
          </button>
          <span>
            The QBOND governor this repository deployed on testnet (<code>deployments/testnet.json</code>): its signers, policy and proposal
            history, read-only.
          </span>
        </div>
        <div className="row" style={{ margin: '16px 0' }}>
          <input style={{ flex: 1 }} placeholder="Governor contract ID (C…)" value={input} onChange={(e) => setInput(e.target.value.trim())} />
          <button disabled={!GovernorClient.addressOk(input)} onClick={() => go(`/govern/${input}`)}>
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
  proposals: ProposalRow[];
  symbol: string;
  now: number;
  /** Release name if the on-chain code is the current Ballast build, else undefined. */
  release?: string;
  wasmHash?: string;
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
      const [mint, admin, proposals, sym, ledger, code] = await Promise.all([
        gov.mintState(),
        gov.isAdmin(),
        gov.proposals(20, cfg),
        chain.view(cfg.asset, 'symbol').then((v) => String(scValToNative(v))).catch(() => meta?.code ?? 'units'),
        chain.server.getLatestLedger(),
        chain.server.getContractInstance(id).then((c) => c.executable).catch(() => undefined),
      ]);
      const wasmHash = code?.type === 'contractExecutableWasm' ? Buffer.from(code.wasmHash.toBytes()).toString('hex') : undefined;
      // Ledger close time is the clock the contract uses.
      const now = Number((ledger as { closeTime?: string }).closeTime ?? Math.floor(Date.now() / 1000));
      setSt({ cfg, mint, admin, proposals, symbol: sym.split(':')[0], now, wasmHash, release: wasmHash && BALLAST_WASM[wasmHash] });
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

  const keys = st ? heldKeys(meta, st.cfg.signers) : [];
  const [out, setOut] = useState<{ title: string; text: string; copied: boolean }>();

  /** Sign the proposal as shown and hand the signature over as text, for a submitter on another device. */
  async function copyBundle(p: GovProposal, slot: number, kind: BundleKind) {
    const title = `${kind === 'approve' ? 'Approval' : 'Cancellation'} of #${p.id} by signer ${slot}`;
    setBusy(`Signing the ${title.toLowerCase()}`);
    setLast(undefined);
    try {
      const { digest, approval } = await gov.signShown(p, kind, keys[slot]!);
      const text = encodeBundle(makeBundle({ networkPassphrase: chain.net.passphrase, governor: id }, p, slot, kind, digest, approval));
      const copied = await navigator.clipboard?.writeText(text).then(() => true, () => false);
      setOut({ title, text, copied: !!copied });
    } catch (e) {
      setLast({ msg: `${title}: ${errText(e)}`, fail: true });
    } finally {
      setBusy(undefined);
    }
  }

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
  // The contract drops mints older than the rolling window when it is read.
  const used = mint.mintedInWindow;
  const pct = Number((used * 1000n) / (cfg.policy.mintWindowLimit || 1n)) / 10;
  // A zero limit or no room under the cap: every mint fails until a policy change.
  const paused = cfg.policy.mintWindowLimit === 0n ? 'limit per window is 0' : cfg.policy.supplyCap - mint.netIssued <= 0n ? 'supply cap reached' : undefined;

  return (
    <>
      <p className="small">
        <a href="#/govern">Governor console</a> / {sym}
      </p>
      <section className="hero">
        <h1>
          {sym} governor{' '}
          <span className="mono small" style={{ wordBreak: 'break-all' }}>
            {id}
          </span>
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
        {!st.release && (
          <p className="status warn" style={{ whiteSpace: 'normal' }}>
            <span className="g">!</span>This governor does not run the current Ballast build
            {st.wasmHash ? ` (code ${st.wasmHash.slice(0, 12)}…)` : ''}; this console is written for {Object.values(BALLAST_WASM)[0]} and some fields or rules may not match.
          </p>
        )}
      </section>

      <div className="stats">
        <div>
          <div className="n">
            {cfg.operationalThreshold} of {cfg.signers.length}
          </div>
          <small>
            ML-DSA-65 approvals to mint, freeze or claw back; {cfg.controlThreshold} of {cfg.signers.length} for admin, policy and signer changes
          </small>
        </div>
        <div>
          <div className="n">{formatAmount(used)}</div>
          <small>
            {cfg.policy.mintWindowLimit > 0n
              ? `minted this window of ${formatAmount(cfg.policy.mintWindowLimit)} (${pct.toFixed(1)}%)`
              : 'minted in the current window; the limit is now 0'}
          </small>
          {cfg.policy.mintWindowLimit > 0n && (
            <div className="meter">
              <span style={{ width: `${Math.min(pct, 100)}%` }} />
            </div>
          )}
          {paused && (
            <span className="status warn" style={{ whiteSpace: 'normal' }}>
              <span className="g" aria-hidden>
                ‖
              </span>
              Minting paused: {paused}
            </span>
          )}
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
      {busy && <p className="note">{busy}… any ML-DSA-65 signing happens in this browser.</p>}
      {out && (
        <div className="section" aria-live="polite">
          <h3>{out.title}</h3>
          <p className="small">
            {out.copied ? 'Copied to the clipboard. ' : ''}Send this text to whoever submits it: it carries a signature over this proposal, not a key.
            Any account can submit it under Submit an approval bundle, below.
          </p>
          <textarea readOnly className="mono" style={{ width: '100%' }} rows={4} value={out.text} aria-label="Approval bundle" onFocus={(e) => e.currentTarget.select()} />
          <div className="row" style={{ gap: 8 }}>
            <button onClick={() => navigator.clipboard?.writeText(out.text).then(() => setOut({ ...out, copied: true }))}>Copy</button>
            <button onClick={() => setOut(undefined)}>Close</button>
            {out.copied && (
              <span className="status good">
                <span className="g" aria-hidden>
                  ✓
                </span>
                Copied
              </span>
            )}
          </div>
        </div>
      )}

      <div className="grid2">
        <Signers cfg={cfg} keys={keys} id={id} onChange={() => setTick((t) => t + 1)} />
        <NewProposal
          cfg={cfg}
          govId={id}
          sym={sym}
          keys={keys}
          defaultTo={meta?.holder}
          busy={!!busy}
          onSubmit={(slot, action, memo) =>
            act(`Propose: ${describe(action, sym)}`, async () => {
              const k = keys[slot];
              if (!k) throw new Error(`this browser holds no key for signer ${slot}`);
              return gov.propose(await feePayer(chain), slot, k, action, memo);
            })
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
          {st.proposals.map((row) => {
            if ('missing' in row)
              return (
                <tr key={String(row.id)}>
                  <td className="num muted">{String(row.id)}</td>
                  <td colSpan={4}>
                    <StatusTag word="Unreadable" />{' '}
                    <small>
                      Proposal #{String(row.id)} could not be read: its ledger entry may be archived (anyone can restore it) or the RPC call failed. The
                      other proposals are shown. <span className="muted">{row.missing.slice(0, 160)}</span>
                    </small>
                  </td>
                </tr>
              );
            const p = row;
            const timelocked = TIMELOCKED.includes(p.action.kind);
            const eta = p.executeAfter;
            const stale = p.epoch !== cfg.epoch;
            // Same bounds as the contract, which fixes them on the proposal.
            const expired = !stale && (p.status === 'Pending' || p.status === 'Approved') && st.now > p.expiresAt;
            const open = (p.status === 'Pending' || p.status === 'Approved') && !stale && !expired;
            const canExec = p.status === 'Approved' && open && st.now >= eta;
            const held = keys.flatMap((k, i) => (k ? [i] : []));
            const c = open ? canceller(p, cfg, held) : undefined;
            const toApprove = open && p.status === 'Pending' ? held.filter((i) => !p.approvals.includes(i)) : [];
            const ctx = detailCtx(p, cfg, sym);
            const d = actionDetail(p.action, ctx);
            const counts = (['added', 'changed', 'removed', 'kept'] as Mark[])
              .map((m) => [m, d.signers?.filter((s) => s.mark === m).length ?? 0] as const)
              .filter(([, n]) => n > 0);
            return (
              <tr key={String(p.id)}>
                <td className="num muted">{String(p.id)}</td>
                <td>
                  <div title={d.address}>{d.summary}</div>
                  {counts.length > 0 && <small>{counts.map(([m, n]) => `${n} ${m === 'changed' ? 'with a new Ed25519 key' : m}`).join(' · ')}</small>}
                  <div>
                    <small>{p.memo}</small>
                  </div>
                  <details open={p.status === 'Pending'}>
                    <summary>Details</summary>
                    <Detail a={p.action} ctx={ctx} />
                  </details>
                </td>
                <td>
                  <span className="chips">
                    {cfg.signers.map((_, i) => (
                      <span key={i} className={`chip ${p.approvals.includes(i) ? 'on' : ''}`} title={p.approvals.includes(i) ? 'approved' : 'not yet'}>
                        {i}
                      </span>
                    ))}
                  </span>{' '}
                  <small title={timelocked ? 'control threshold, fixed when proposed' : 'operational threshold, fixed when proposed'}>
                    {p.approvals.length}/{p.threshold}
                  </small>
                </td>
                <td>
                  <StatusTag word={stale && (p.status === 'Pending' || p.status === 'Approved') ? 'Stale' : p.status} />
                  {open && p.status === 'Pending' && <div className="small">open for {fmtDur(p.expiresAt - st.now)}</div>}
                  {open && p.status === 'Approved' && timelocked && st.now < eta && <div className="small">executable in {fmtDur(eta - st.now)}</div>}
                </td>
                <td>
                  <div className="row" style={{ gap: 8 }}>
                    {expired && <StatusTag word="Expired" />}
                    {toApprove.map((i) => (
                      <span key={i} className="row" style={{ gap: 8 }}>
                        <button disabled={!!busy} onClick={() => act(`Approve #${p.id} as signer ${i}`, async () => gov.approve(await feePayer(chain), p, i, keys[i]!))}>
                          Approve as {i}
                        </button>
                        <button disabled={!!busy} onClick={() => copyBundle(p, i, 'approve')} title="Sign here, submit from any device">
                          Copy approval as {i}
                        </button>
                      </span>
                    ))}
                    {canExec && (
                      <button className="primary" disabled={!!busy} onClick={() => act(`Execute #${p.id}`, async () => gov.execute(await feePayer(chain), p.id))}>
                        Execute
                      </button>
                    )}
                    {c && 'slot' in c && (
                      <button
                        disabled={!!busy}
                        onClick={() => act(c.label === 'Withdraw' ? `Withdraw #${p.id}` : `Veto #${p.id} as signer ${c.slot}`, async () => gov.cancel(await feePayer(chain), p, c.slot, keys[c.slot]!))}
                      >
                        {c.label}
                      </button>
                    )}
                    {c && 'slot' in c && (
                      <button disabled={!!busy} onClick={() => copyBundle(p, c.slot, 'cancel')} title="Sign here, submit from any device">
                        Copy {c.label === 'Withdraw' ? 'withdrawal' : `veto as ${c.slot}`}
                      </button>
                    )}
                  </div>
                  {c && 'reason' in c && <div className="small">{c.reason}</div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <small>
        Every approval is a FIPS 204 ML-DSA-65 signature over sha256 of the proposal's XDR, bound to this network, this governor, the signer set and the
        proposal number. The browser computes that digest from the proposal as shown on this page, signs exactly that, and refuses if the contract's own{' '}
        <code>digest()</code> differs.
      </small>

      <SubmitBundle gov={gov} cfg={cfg} sym={sym} busy={!!busy} onDone={() => setTick((t) => t + 1)} />

    </>
  );
}

interface Checked {
  bs?: Bundle[];
  p?: GovProposal;
  /** One verified approval per bundle, in the same order. */
  approvals?: Approval[];
  /** Ledger close time when checked: the contract's clock. */
  now?: number;
  error?: string;
}

/**
 * Paste one bundle signed on another device, or several approvals of one proposal; check each against
 * the chain's proposal, then submit them as the fee payer (several go in one approve_batch transaction).
 */
function SubmitBundle({ gov, cfg, sym, busy, onDone }: { gov: GovernorClient; cfg: GovConfig; sym: string; busy: boolean; onDone: () => void }) {
  const [text, setText] = useState('');
  const [res, setRes] = useState<Checked>();
  const [working, setWorking] = useState<string>();
  const [sent, setSent] = useState<{ msg: string; hash?: string; fail?: boolean }>();
  const net = { networkPassphrase: chain.net.passphrase, governor: gov.id };

  async function check() {
    setWorking('Checking');
    setRes(undefined);
    setSent(undefined);
    const r: Checked = {};
    try {
      const parts = splitBundles(text);
      // With several bundles, say which one an error is about.
      const label = <T,>(l: string, f: () => T) => (parts.length > 1 ? field(l, f) : f());
      const bs = parts.map((t, i) => label(`Bundle ${i + 1}`, () => decodeBundle(t)));
      bs.forEach((b) => checkTarget(b, net));
      const first = bs[0];
      if (bs.some((b) => b.id !== first.id)) throw new Error(`All bundles must sign the same proposal; these sign #${[...new Set(bs.map((b) => b.id))].join(', #')}.`);
      if (bs.length > 1 && bs.some((b) => b.kind !== 'approve')) throw new Error('Only approvals can be submitted together; submit a cancellation on its own.');
      const dup = bs.find((b, i) => bs.findIndex((c) => c.signer === b.signer) !== i);
      if (dup) throw new Error(`Two bundles come from signer ${dup.signer}; each signer approves once.`);
      r.bs = bs;
      const [prop, ledger] = await Promise.all([gov.proposal(BigInt(first.id), cfg), chain.server.getLatestLedger()]);
      r.p = prop;
      r.now = Number((ledger as { closeTime?: string }).closeTime ?? Math.floor(Date.now() / 1000));
      const p = r.p;
      r.approvals = bs.map((b) => label(`Signer ${b.signer}'s bundle`, () => checkBundle(b, { ...net, proposal: p, signers: cfg.signers }).approval));
    } catch (e) {
      r.error = errText(e);
    } finally {
      setRes(r);
      setWorking(undefined);
    }
  }

  const { bs, p, approvals, now } = res ?? {};
  const b = bs?.[0];
  const many = (bs?.length ?? 0) > 1;
  const what = b?.kind === 'cancel' ? 'cancellation' : many ? 'approvals' : 'approval';
  const who = bs ? (many ? `signers ${bs.map((x) => x.signer).join(', ')}` : `signer ${bs[0].signer}`) : '';
  const blocker = bs && p && now !== undefined ? submitBlocker(bs, p, cfg, now) : undefined;

  async function submit() {
    if (!bs || !b || !p || !approvals) return;
    const label = `Submit ${who}'s ${what} of #${p.id}`;
    setWorking('Submitting');
    try {
      const fee = await feePayer(chain);
      const r = many
        ? await gov.approveBatch(fee, p, bs)
        : b.kind === 'approve'
          ? await gov.submitApproval(fee, p.id, b.signer, approvals[0])
          : await gov.submitCancel(fee, p.id, b.signer, approvals[0]);
      setSent({ msg: `${label}: done${'status' in r ? `, proposal is ${String(r.status).toLowerCase()}` : ''}`, hash: r.hash });
      setText('');
      setRes(undefined);
    } catch (e) {
      setSent({ msg: `${label}: ${errText(e)}`, fail: true });
    } finally {
      setWorking(undefined);
      onDone();
    }
  }

  const tick = (word: string) => (
    <div>
      <span className="status good" style={{ whiteSpace: 'normal' }}>
        <span className="g" aria-hidden>
          ✓
        </span>
        {word}
      </span>
    </div>
  );

  return (
    <div className="section">
      <h2>Submit an approval bundle</h2>
      <p className="muted" style={{ maxWidth: 820 }}>
        Paste a bundle a signer copied on another device, or several approvals of the same proposal, one after another, to submit them together in one
        transaction. This browser reads the proposal from the chain, shows it, recomputes its digest and verifies each ML-DSA-65 signature against that
        signer's public key before anything is sent. The fee payer submits them and gains no authority.
      </p>
      <textarea
        className="mono"
        style={{ width: '100%' }}
        rows={3}
        placeholder="ballast1.…  (one or more)"
        aria-label="Approval bundles to submit"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setRes(undefined);
        }}
      />
      <div className="row" style={{ marginTop: 8 }}>
        <button onClick={check} disabled={!text.trim() || !!working || busy}>
          {working === 'Checking' ? 'Checking…' : 'Check'}
        </button>
      </div>
      {b && p && (
        <table style={{ marginTop: 16 }}>
          <tbody>
            <tr>
              <td className="small">Proposal on chain</td>
              <td>
                #{String(p.id)} · {describe(p.action, sym)} · <StatusTag word={p.status} />
              </td>
            </tr>
            <tr>
              <td className="small">What it does</td>
              <td>
                <Detail a={p.action} ctx={detailCtx(p, cfg, sym)} />
              </td>
            </tr>
            <tr>
              <td className="small">Memo</td>
              <td>{p.memo || <span className="muted">none</span>}</td>
            </tr>
            <tr>
              <td className="small">Signed by</td>
              <td>
                {bs!.map((x, i) => (
                  <span key={x.signer}>
                    {i > 0 && ', '}signer {x.signer}
                    {cfg.signers[x.signer] && <span className="mono small"> {fingerprint(cfg.signers[x.signer].mlDsaPk)}</span>}
                  </span>
                ))}
                , {what}
                {many && `; with these, ${p.approvals.length + bs!.length} of the ${p.threshold} approvals it needs`}
              </td>
            </tr>
          </tbody>
        </table>
      )}
      {approvals && bs && b && p && (
        <div style={{ marginTop: 8 }}>
          {tick(`Digest matches proposal #${p.id} as read from the chain (${b.digest.slice(0, 16)}…)`)}
          {bs.map((x) => (
            <div key={x.signer}>
              {tick(`ML-DSA-65 signature verifies against signer ${x.signer}'s public key${cfg.signers[x.signer]?.ed25519Pk ? ', with its Ed25519 co-signature' : ''}`)}
            </div>
          ))}
        </div>
      )}
      {res?.error && (
        <p className="fail" role="alert" style={{ marginTop: 8 }}>
          {res.error}
        </p>
      )}
      {approvals && blocker && <p className="fail" style={{ marginTop: 8 }}>{blocker}</p>}
      {approvals && !blocker && (
        <div className="row" style={{ marginTop: 8 }}>
          <button className="primary" onClick={submit} disabled={!!working || busy}>
            {working === 'Submitting' ? 'Submitting…' : `Submit ${who}'s ${what}${many ? ' in one transaction' : ''}`}
          </button>
        </div>
      )}
      {sent && (
        <p className={sent.fail ? 'fail' : 'note'} role="status">
          {sent.msg} <Tx hash={sent.hash} explorer={EX} />
        </p>
      )}
    </div>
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
          rememberSeed(id, s);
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
      <DeviceKey id={id} />
    </div>
  );
}

/**
 * Create a signer key in this browser and show only its public key, for a proposer elsewhere to add
 * by public key. The seed is kept here, matched by public key, and never shown.
 */
function DeviceKey({ id }: { id: string }) {
  const [key, setKey] = useState<SignerKey>();
  const [hybrid, setHybrid] = useState(false);
  const [copied, setCopied] = useState<string>();
  const create = () => {
    const k = newSigner(hybrid);
    rememberSeed(id, k.seed);
    setKey(k);
    setCopied(undefined);
  };
  const copy = (what: string, text: string) => navigator.clipboard?.writeText(text).then(() => setCopied(what), () => setCopied(undefined));
  const g = key?.ed25519Pk && StrKey.encodeEd25519PublicKey(Buffer.from(key.ed25519Pk));
  return (
    <details style={{ marginTop: 16 }}>
      <summary>Become a signer from this device</summary>
      <p className="small">
        Create a key here and send its public key to a signer who can propose; they add it under Change signers, Paste a public key. The seed stays in
        this browser and is not shown.
      </p>
      <div className="row" style={{ gap: 8 }}>
        <button onClick={create}>{key ? 'Create another key' : 'Create a key on this device'}</button>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={hybrid} onChange={(e) => setHybrid(e.target.checked)} /> hybrid (also Ed25519)
        </label>
      </div>
      {key && (
        <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
          <label>
            ML-DSA-65 public key, {fingerprint(key.mlDsaPk)} (1952 bytes, hex)
            <textarea readOnly className="mono" rows={3} value={toHex(key.mlDsaPk)} aria-label="ML-DSA-65 public key" onFocus={(e) => e.currentTarget.select()} />
          </label>
          {g && (
            <label>
              Ed25519 public key
              <input readOnly className="mono" value={g} onFocus={(e) => e.currentTarget.select()} />
            </label>
          )}
          <div className="row" style={{ gap: 8 }}>
            <button onClick={() => copy('ML-DSA-65 key', toHex(key.mlDsaPk))}>Copy ML-DSA-65 key</button>
            {g && <button onClick={() => copy('Ed25519 key', g)}>Copy Ed25519 key</button>}
            {copied && (
              <span className="status good" role="status">
                <span className="g" aria-hidden>
                  ✓
                </span>
                Copied the {copied}
              </span>
            )}
          </div>
        </div>
      )}
    </details>
  );
}

const policyForm = (p: Policy): PolicyForm => ({
  window: String(p.mintWindowSecs),
  limit: formatAmount(p.mintWindowLimit),
  cap: formatAmount(p.supplyCap),
  timelock: String(p.timelockSecs),
  ttl: String(p.proposalTtlSecs),
});

/** One row of a proposed signer set. `was` is the row's index in the current set. */
interface DraftSigner {
  pub: SignerPub;
  fresh?: SignerKey;
  /** Added by public key; its seed is on another device. */
  pasted?: boolean;
  was?: number;
}

const currentDraft = (cfg: GovConfig): DraftSigner[] => cfg.signers.map((pub, was) => ({ pub, was }));
const freshRow = (k: SignerKey, was?: number): DraftSigner => ({ pub: { mlDsaPk: k.mlDsaPk, ed25519Pk: k.ed25519Pk }, fresh: k, was });

function NewProposal({
  cfg,
  govId,
  sym,
  keys,
  defaultTo,
  busy,
  onSubmit,
}: {
  cfg: GovConfig;
  govId: string;
  sym: string;
  keys: (SignerKey | undefined)[];
  defaultTo?: string;
  busy: boolean;
  onSubmit: (slot: number, a: Action, memo: string) => void;
}) {
  const held = keys.flatMap((k, i) => (k ? [i] : []));
  const [slot, setSlot] = useState(held[0] ?? 0);
  // Slots move when the signer set changes; fall back to a held one.
  const proposer = held.includes(slot) ? slot : (held[0] ?? 0);
  const [choice, setChoice] = useState<Choice>('Mint');
  const [addr, setAddr] = useState(defaultTo ?? '');
  const [amount, setAmount] = useState('1000');
  const [memo, setMemo] = useState('');
  const [bad, setBad] = useState<string>();

  const [pol, setPol] = useState(() => policyForm(cfg.policy));
  const polKey = Object.values(cfg.policy).join(',');
  useEffect(() => setPol(policyForm(cfg.policy)), [polKey]);

  const [draft, setDraft] = useState(() => currentDraft(cfg));
  const [opT, setOpT] = useState(cfg.operationalThreshold);
  const [ctlT, setCtlT] = useState(cfg.controlThreshold);
  const [hybrid, setHybrid] = useState(false);
  const resetDraft = () => {
    setDraft(currentDraft(cfg));
    setOpT(cfg.operationalThreshold);
    setCtlT(cfg.controlThreshold);
  };
  // A new epoch means a new signer set: start the draft from it.
  useEffect(resetDraft, [cfg.epoch]);

  const rotate = (i: number) => setDraft((d) => d.map((r, j) => (j === i ? freshRow(newSigner(!!r.pub.ed25519Pk), r.was) : r)));
  const remove = (i: number) => {
    setDraft((d) => d.filter((_, j) => j !== i));
    setOpT((t) => Math.min(t, draft.length - 1));
    setCtlT((t) => Math.min(t, draft.length - 1));
  };
  const add = () => setDraft((d) => [...d, freshRow(newSigner(hybrid))]);

  const [pasteMl, setPasteMl] = useState('');
  const [pasteEd, setPasteEd] = useState('');
  // -1 adds a signer; otherwise the pasted key replaces that row.
  const [pasteAt, setPasteAt] = useState(-1);
  const [pasteBad, setPasteBad] = useState<string>();
  const at = pasteAt < draft.length ? pasteAt : -1;
  const paste = () => {
    try {
      const pub = parseSignerPub(pasteMl, pasteEd, draft.map((r) => r.pub));
      if (at < 0 && draft.length >= MAX_SIGNERS) throw new Error(`A signer set has at most ${MAX_SIGNERS} signers.`);
      setDraft((d) => (at < 0 ? [...d, { pub, pasted: true }] : d.map((r, j) => (j === at ? { pub, pasted: true, was: r.was } : r))));
      setPasteMl('');
      setPasteEd('');
      setPasteAt(-1);
      setPasteBad(undefined);
    } catch (e) {
      setPasteBad((e as Error).message);
    }
  };

  const build = (): Action => {
    if (NEEDS_ADDR.includes(choice) && !GovernorClient.addressOk(addr)) throw new Error('Enter a valid G… or C… address');
    switch (choice) {
      case 'Mint':
        return { kind: 'Mint', to: addr, amount: field('Amount', () => parseAmount(amount)) };
      case 'Clawback':
        return { kind: 'Clawback', from: addr, amount: field('Amount', () => parseAmount(amount)) };
      case 'Freeze':
        return { kind: 'SetAuthorized', id: addr, authorized: false };
      case 'Unfreeze':
        return { kind: 'SetAuthorized', id: addr, authorized: true };
      case 'SetAdmin':
        return { kind: 'SetAdmin', admin: new Address(addr).toString() };
      case 'SetPolicy': {
        const policy = parsePolicy(pol);
        if (Object.values(policy).join(',') === polKey) throw new Error('Nothing changes: edit at least one field.');
        return { kind: 'SetPolicy', policy };
      }
      case 'SetSigners': {
        const n = draft.length;
        if (n < 1 || n > MAX_SIGNERS) throw new Error(`A signer set has 1 to ${MAX_SIGNERS} signers.`);
        const bad = checkThresholds(n, opT, ctlT);
        if (bad.length) throw new Error(bad[0]);
        const same =
          n === cfg.signers.length &&
          opT === cfg.operationalThreshold &&
          ctlT === cfg.controlThreshold &&
          draft.every((r, i) => !r.fresh && !r.pasted && r.was === i);
        if (same) throw new Error('Nothing changes: rotate, add or remove a signer, or change a threshold.');
        return { kind: 'SetSigners', signers: draft.map((r) => r.pub), operationalThreshold: opT, controlThreshold: ctlT };
      }
    }
  };

  const submit = () => {
    try {
      setBad(undefined);
      const a = build();
      // Keep new seeds before proposing; they are stored by public key, so current slots are untouched.
      for (const r of a.kind === 'SetSigners' ? draft : []) if (r.fresh) rememberSeed(govId, r.fresh.seed);
      onSubmit(proposer, a, memo);
    } catch (e) {
      setBad((e as Error).message);
    }
  };

  const timelock = Number(cfg.policy.timelockSecs);
  const ttl = Number(cfg.policy.proposalTtlSecs);
  // What the proposer would sign; nothing while the form is incomplete.
  let preview: Action | undefined;
  try {
    preview = build();
  } catch {
    preview = undefined;
  }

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
          <select value={choice} onChange={(e) => setChoice(e.target.value as Choice)}>
            <option value="Mint">Mint</option>
            <option value="Freeze">Freeze a holder</option>
            <option value="Unfreeze">Unfreeze a holder</option>
            <option value="Clawback">Claw back</option>
            <option value="SetAdmin">Hand admin to another address (timelocked)</option>
            <option value="SetPolicy">Change policy (timelocked)</option>
            <option value="SetSigners">Change signers (timelocked)</option>
          </select>
        </label>
        {NEEDS_ADDR.includes(choice) && (
          <label>
            {choice === 'Mint' ? 'Recipient' : choice === 'SetAdmin' ? 'New admin' : 'Holder'}
            <input className="wide mono" value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="G… or C…" />
          </label>
        )}
        {(choice === 'Mint' || choice === 'Clawback') && (
          <label>
            Amount ({sym})
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
        )}
        {choice === 'SetPolicy' && (
          <>
            <label>
              Mint window (seconds)
              <input inputMode="numeric" value={pol.window} onChange={(e) => setPol({ ...pol, window: e.target.value })} />
            </label>
            <label>
              Most minted per window ({sym})
              <input inputMode="decimal" value={pol.limit} onChange={(e) => setPol({ ...pol, limit: e.target.value })} />
            </label>
            <label>
              Supply cap, net of clawbacks ({sym})
              <input inputMode="decimal" value={pol.cap} onChange={(e) => setPol({ ...pol, cap: e.target.value })} />
            </label>
            <label>
              Timelock on admin, policy and signer changes (seconds)
              <input inputMode="numeric" value={pol.timelock} onChange={(e) => setPol({ ...pol, timelock: e.target.value })} />
            </label>
            <label>
              Proposal time to live (seconds)
              <input inputMode="numeric" value={pol.ttl} onChange={(e) => setPol({ ...pol, ttl: e.target.value })} />
            </label>
          </>
        )}
        {choice === 'SetSigners' && (
          <div>
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Key</th>
                  <th>From</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {draft.map((r, i) => (
                  <tr key={fingerprint(r.pub.mlDsaPk)}>
                    <td className="mono">{i}</td>
                    <td className="mono" title="sha256 of the ML-DSA-65 public key">
                      {fingerprint(r.pub.mlDsaPk)}
                    </td>
                    <td>
                      {r.fresh
                        ? r.was !== undefined
                          ? `new key for #${r.was}`
                          : 'new signer'
                        : r.pasted
                          ? r.was !== undefined
                            ? `pasted key for #${r.was}`
                            : 'pasted key'
                          : `current #${r.was}`}
                      {r.pub.ed25519Pk ? ', hybrid' : ''}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 8, flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
                        <button onClick={() => rotate(i)} aria-label={`Rotate signer ${i} to a new key`}>
                          Rotate
                        </button>
                        <button onClick={() => remove(i)} disabled={draft.length <= 1} aria-label={`Remove signer ${i}`}>
                          Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row" style={{ marginTop: 8, gap: 8 }}>
              <button onClick={add} disabled={draft.length >= MAX_SIGNERS}>
                Add a new signer
              </button>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={hybrid} onChange={(e) => setHybrid(e.target.checked)} /> hybrid (also Ed25519)
              </label>
              <button onClick={resetDraft}>Reset</button>
            </div>
            <fieldset style={{ marginTop: 16, display: 'grid', gap: 8, border: 0, padding: 0 }}>
              <legend className="small">Paste a public key, for a signer whose key is on another device</legend>
              <label>
                ML-DSA-65 public key (1952 bytes, hex)
                <textarea className="mono" rows={2} value={pasteMl} onChange={(e) => setPasteMl(e.target.value)} placeholder="3904 hex characters" />
              </label>
              <label>
                Ed25519 public key, hybrid signers only (optional)
                <input className="mono" value={pasteEd} onChange={(e) => setPasteEd(e.target.value)} placeholder="G…" />
              </label>
              <div className="row" style={{ gap: 8 }}>
                <select value={at} onChange={(e) => setPasteAt(Number(e.target.value))} aria-label="Where the pasted key goes">
                  <option value={-1}>as a new signer</option>
                  {draft.map((_, i) => (
                    <option key={i} value={i}>
                      replacing #{i}
                    </option>
                  ))}
                </select>
                <button onClick={paste} disabled={!pasteMl.trim()}>
                  Add this key
                </button>
              </div>
              {pasteBad && (
                <p className="fail" role="alert">
                  {pasteBad}
                </p>
              )}
            </fieldset>
            <label style={{ marginTop: 8 }}>
              Operational approvals (mint, freeze, claw back)
              <select
                value={opT}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setOpT(v);
                  setCtlT((c) => Math.max(c, v));
                }}
              >
                {draft.map((_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1} of {draft.length}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ marginTop: 8 }}>
              Control approvals (admin, policy and signer changes)
              <select value={ctlT} onChange={(e) => setCtlT(Number(e.target.value))}>
                {draft.map((_, i) =>
                  i + 1 < opT ? null : (
                    <option key={i} value={i + 1}>
                      {i + 1} of {draft.length}
                    </option>
                  ),
                )}
              </select>
            </label>
            <small>
              New keys are generated in this browser and kept with this governor's seeds, matched by public key; a pasted key's seed stays on its
              own device. Once the change executes, signer numbers follow this list.
            </small>
          </div>
        )}
        {TIMELOCKED_CHOICES.includes(choice) && (
          <p className="note">
            Timelocked: after {cfg.controlThreshold} of {cfg.signers.length} signers approve, anyone can execute it once {fmtDur(timelock)} has passed,
            and within {fmtDur(ttl)} after that. Until then any one signer can veto it
            {choice === 'SetSigners'
              ? ', except a signer this change removes; you can withdraw it yourself while it is pending. Once approved, a change that replaces every signer cannot be vetoed by anyone, so rotate in stages if you want a veto window. Executing it starts a new signer epoch, so every other open proposal goes stale.'
              : '.'}
          </p>
        )}
        <label>
          Memo (signed, stored on chain)
          <input className="wide" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="e.g. subscription ref 2026-12-15" />
        </label>
        <label>
          Propose as signer
          <select value={proposer} onChange={(e) => setSlot(Number(e.target.value))}>
            {held.map((i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        </label>
        {preview && (
          <div>
            <small>Signer {proposer} signs exactly this, with the memo above:</small>
            <Detail a={preview} ctx={{ code: sym, current: cfg }} />
          </div>
        )}
        <div>
          <button className="primary" disabled={busy} onClick={submit}>
            Sign and propose
          </button>
        </div>
        {bad && (
          <p className="fail" role="alert">
            {bad}
          </p>
        )}
      </div>
    </div>
  );
}

const STATUS: Record<string, { g: string; tone: string }> = {
  Pending: { g: '…', tone: 'warn' },
  Approved: { g: '…', tone: 'warn' },
  Executed: { g: '✓', tone: 'good' },
  Cancelled: { g: '✕', tone: 'neutral' },
  Stale: { g: '○', tone: 'neutral' },
  Expired: { g: '○', tone: 'neutral' },
  Unreadable: { g: '!', tone: 'warn' },
};

function StatusTag({ word }: { word: string }) {
  const s = STATUS[word] ?? { g: '?', tone: 'neutral' };
  return (
    <span className={`status ${s.tone}`}>
      <span className="g" aria-hidden>
        {s.g}
      </span>
      {word}
    </span>
  );
}

