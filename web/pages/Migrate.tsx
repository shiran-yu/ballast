import { useState } from 'react';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { Chain } from '../../lib/net.ts';
import * as deploy from '../../lib/deploy.ts';
import { GovernorClient } from '../../lib/client.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { type SignerKey, fingerprint, newSigner, toHex } from '../../lib/governor.ts';
import { checkMigration, controlWarning } from '../../lib/validate.ts';
import { Addr, Tx, errText } from '../ui.tsx';
import { feePayer, saveGov } from '../keys.ts';
import { go } from '../router.ts';

const chain = new Chain();
const EX = chain.net.explorer;
/** sha256 of public/ballast_governor.wasm; the wizard installs it if testnet has been reset. */
const WASM_HASH = 'faa84a6826460a4b9c036de134429d79a9570d7fb5fa9fda3d3c210871657c5e';

interface Step {
  label: string;
  state: 'todo' | 'run' | 'done' | 'err';
  hash?: string;
  detail?: string;
}

const PLAN = [
  'Create a testnet issuer and a holder (friendbot)',
  'Issuer sets AUTH_REVOCABLE and AUTH_CLAWBACK_ENABLED',
  'Holder opens a trustline',
  'Deploy the Stellar Asset Contract',
  'Install the governor code (skipped when already on testnet)',
  'Deploy the governor with your ML-DSA-65 signers and policy',
  'Issuer hands the SAC admin to the governor',
  'Check governor.is_admin() before going further',
  'Issuer sets its own key weight to 0 (lock)',
];

export function Migrate() {
  const [code, setCode] = useState('QBOND');
  // 2-of-4 operational, 3-of-4 control: one lost key blocks nothing.
  const [n, setN] = useState(4);
  const [op, setOp] = useState(2);
  const [ctl, setCtl] = useState(3);
  const [hybrid, setHybrid] = useState(false);
  const [limit, setLimit] = useState('1000000');
  const [cap, setCap] = useState('10000000');
  const [timelock, setTimelock] = useState('120');
  const [ttl, setTtl] = useState('86400');
  const [steps, setSteps] = useState<Step[]>([]);
  const [result, setResult] = useState<{ gov: string; issuer: string; signers: SignerKey[] }>();
  const [running, setRunning] = useState(false);
  const [fatal, setFatal] = useState<string>();

  const check = checkMigration({ code, signers: n, operational: op, control: ctl, policy: { window: '86400', limit, cap, timelock, ttl } });

  async function run() {
    const policy = check.policy;
    if (!policy) return;
    setRunning(true);
    setResult(undefined);
    setFatal(undefined);
    const s: Step[] = PLAN.map((label) => ({ label, state: 'todo' }));
    setSteps([...s]);
    let i = 0;
    let stepFailed = false;
    const doStep = async <T,>(f: () => Promise<T & { hash?: string }>, detail?: (r: T) => string): Promise<T> => {
      s[i] = { ...s[i], state: 'run' };
      setSteps([...s]);
      try {
        const r = await f();
        s[i] = { ...s[i], state: 'done', hash: r.hash, detail: detail?.(r) };
        setSteps([...s]);
        i++;
        return r;
      } catch (e) {
        s[i] = { ...s[i], state: 'err', detail: errText(e) };
        setSteps([...s]);
        stepFailed = true;
        throw e;
      }
    };
    try {
      const payer = await feePayer(chain);
      const issuer = Keypair.random();
      const holder = Keypair.random();
      const asset = new Asset(code, issuer.publicKey());
      const signers = Array.from({ length: n }, () => newSigner(hybrid));

      await doStep(async () => {
        await Promise.all([chain.fund(issuer.publicKey()), chain.fund(holder.publicKey())]);
        return { hash: undefined };
      }, () => `issuer ${issuer.publicKey().slice(0, 8)}…, holder ${holder.publicKey().slice(0, 8)}…`);
      await doStep(() => deploy.setIssuerFlags(chain, issuer, true));
      await doStep(() => deploy.openTrustline(chain, holder, asset));
      const sac = await doStep(() => deploy.deploySac(chain, payer, asset), (r) => r.id);
      await doStep(async () => {
        if (await deploy.wasmInstalled(chain, WASM_HASH)) return { hash: undefined, wasmHash: WASM_HASH };
        const r = await fetch('ballast_governor.wasm');
        if (!r.ok) throw new Error(`could not fetch ballast_governor.wasm (HTTP ${r.status})`);
        const wasm = new Uint8Array(await r.arrayBuffer());
        // Install only the reviewed code: the file must hash to the pinned WASM_HASH.
        if (toHex(sha256(wasm)) !== WASM_HASH) throw new Error(`ballast_governor.wasm hashes to ${toHex(sha256(wasm)).slice(0, 12)}…, not the pinned ${WASM_HASH.slice(0, 12)}…; not installing it`);
        const up = await deploy.uploadWasm(chain, payer, wasm);
        if (up.wasmHash !== WASM_HASH) throw new Error(`network installed code ${up.wasmHash.slice(0, 12)}…, expected ${WASM_HASH.slice(0, 12)}…`);
        return up;
      }, (r) => `code ${r.wasmHash.slice(0, 12)}…`);
      const g = await doStep(() => deploy.deployGovernor(chain, payer, WASM_HASH, sac.id, signers, op, ctl, policy), (r) => r.id);
      saveGov({
        id: g.id,
        code,
        issuer: issuer.publicKey(),
        holder: holder.publicKey(),
        holderSecret: holder.secret(),
        seeds: signers.map((x) => toHex(x.seed)),
        createdAt: new Date().toISOString(),
      });
      await doStep(() => deploy.handAdminToGovernor(chain, issuer, sac.id, g.id));
      await doStep(async () => {
        if (!(await new GovernorClient(chain, g.id).isAdmin())) throw new Error('governor is not the admin; issuer key left unlocked');
        return { hash: undefined };
      }, () => 'true');
      await doStep(() => deploy.lockIssuer(chain, issuer));
      setResult({ gov: g.id, issuer: issuer.publicKey(), signers });
    } catch (e) {
      // A failing step shows its own error; anything else (fee payer, key generation) shows here.
      if (!stepFailed) setFatal(errText(e));
    } finally {
      setRunning(false);
    }
  }

  return (
    <>
      <h1>Migrate an asset to post-quantum control</h1>
      <p className="lede" style={{ maxWidth: 820, marginTop: 8 }}>
        This wizard rehearses the whole migration on testnet with a fresh asset, in about a minute. Each on-chain step is a real testnet transaction you can
        open on StellarExpert. On mainnet the issuer signs the same steps with its own wallet; the lock comes last and only after the governor is confirmed as admin.
      </p>

      <div className="section grid2">
        <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
          <label>
            Asset code
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          </label>
          <div className="row">
            <label>
              Signers (ML-DSA-65)
              <input
                type="number"
                min={1}
                max={10}
                value={n}
                onChange={(e) => setN(Number(e.target.value))}
                style={{ width: 96 }}
              />
            </label>
            <label>
              Operational approvals
              <input type="number" min={1} max={n} value={op} onChange={(e) => setOp(Number(e.target.value))} style={{ width: 96 }} />
            </label>
            <label>
              Control approvals
              <input type="number" min={op} max={n} value={ctl} onChange={(e) => setCtl(Number(e.target.value))} style={{ width: 96 }} />
            </label>
          </div>
          <small>
            Operational: mint, freeze, claw back, pause minting (at once). Control: hand over the admin, change the policy or the signers,
            unpause minting (also timelocked).
          </small>
          {check.errors.length === 0 && controlWarning(n, ctl) && (
            <p className="status warn" role="status" style={{ whiteSpace: 'normal' }}>
              <span className="g" aria-hidden>
                !
              </span>
              {controlWarning(n, ctl)}
            </p>
          )}
          <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={hybrid} onChange={(e) => setHybrid(e.target.checked)} /> Hybrid: each signer also needs an Ed25519 signature
          </label>
        </div>
        <div style={{ display: 'grid', gap: 8 }}>
          <label>
            Limit per window (the mint window is 24 h)
            <input value={limit} onChange={(e) => setLimit(e.target.value)} />
          </label>
          <label>
            Supply cap
            <input value={cap} onChange={(e) => setCap(e.target.value)} />
          </label>
          <label>
            Timelock on admin, policy and signer changes (seconds, 60 to 31536000; 172800 = 48 h in production)
            <input inputMode="numeric" value={timelock} onChange={(e) => setTimelock(e.target.value)} />
          </label>
          <label>
            Proposal time to live (seconds, 300 to 31536000; 86400 = 1 day)
            <input inputMode="numeric" value={ttl} onChange={(e) => setTtl(e.target.value)} />
          </label>
        </div>
      </div>
      <div className="row" style={{ marginTop: 16 }}>
        <button className="primary" disabled={check.errors.length > 0 || running} onClick={run}>
          {running ? 'Running…' : 'Run on testnet'}
        </button>
        <small>Fees are paid by a testnet account this browser creates; it has no authority over the asset.</small>
      </div>
      {check.errors.length > 0 && (
        <div className="fail" style={{ marginTop: 16 }}>
          {check.errors.map((m) => (
            <div key={m}>{m}</div>
          ))}
        </div>
      )}
      {fatal && (
        <p className="fail" role="alert" style={{ marginTop: 16 }}>
          The migration stopped: {fatal}
        </p>
      )}

      <h3>{steps.length ? 'Progress' : `What Run does, in ${PLAN.length} steps`}</h3>
      <ol className="steps">
        {(steps.length ? steps : PLAN.map((label): Step => ({ label, state: 'todo' }))).map((s) => (
          <li key={s.label} className={s.state === 'todo' ? '' : s.state}>
            <div>
              {s.label}
              {s.detail && <div className={s.state === 'err' ? 'fail' : 'small mono'}>{s.detail}</div>}
            </div>
            <Tx hash={s.hash} explorer={EX} />
          </li>
        ))}
      </ol>

      {result && (
        <div className="section">
          <h2>{code} is now governed by post-quantum keys</h2>
          <p>
            Governor <Addr a={result.gov} explorer={EX} kind="contract" />. The issuer <Addr a={result.issuer} explorer={EX} /> can no longer sign
            anything. Signer seeds are kept in this browser for the demo; save them if you want to act from elsewhere:
          </p>
          <table>
            <tbody>
              {result.signers.map((s, i) => (
                <tr key={i}>
                  <td className="mono">{i}</td>
                  <td className="mono">{fingerprint(s.mlDsaPk)}</td>
                  <td className="mono small" style={{ wordBreak: 'break-all' }}>
                    {toHex(s.seed)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 16 }}>
            <button className="primary" onClick={() => go(`/govern/${result.gov}`)}>
              Open the governor console
            </button>
            <button onClick={() => go(`/asset/testnet/${code}/${result.issuer}`)}>See the control report</button>
          </div>
        </div>
      )}
    </>
  );
}
