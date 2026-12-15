import { useState } from 'react';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { Chain } from '../../lib/net.ts';
import * as deploy from '../../lib/deploy.ts';
import { GovernorClient } from '../../lib/client.ts';
import { type Policy, type SignerKey, fingerprint, newSigner, parseAmount, toHex } from '../../lib/governor.ts';
import { Addr, Tx, errText } from '../ui.tsx';
import { feePayer, saveGov } from '../keys.ts';
import { go } from '../router.ts';

const chain = new Chain();
const EX = chain.net.explorer;
/** sha256 of public/ballast_governor.wasm; the wizard installs it if testnet has been reset. */
const WASM_HASH = '5af9be31c8ed4ae3121cb39cf8df04b85f9aced9c2445464e06a487fedf23dc5';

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
  const [n, setN] = useState(3);
  const [k, setK] = useState(2);
  const [hybrid, setHybrid] = useState(false);
  const [limit, setLimit] = useState('1000000');
  const [cap, setCap] = useState('10000000');
  const [timelock, setTimelock] = useState(120);
  const [steps, setSteps] = useState<Step[]>([]);
  const [result, setResult] = useState<{ gov: string; issuer: string; signers: SignerKey[] }>();
  const [running, setRunning] = useState(false);

  const valid = /^[A-Za-z0-9]{1,12}$/.test(code) && n >= 1 && n <= 10 && k >= 1 && k <= n;

  async function run() {
    setRunning(true);
    setResult(undefined);
    const s: Step[] = PLAN.map((label) => ({ label, state: 'todo' }));
    setSteps([...s]);
    let i = 0;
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
        throw e;
      }
    };
    try {
      const payer = await feePayer(chain);
      const issuer = Keypair.random();
      const holder = Keypair.random();
      const asset = new Asset(code, issuer.publicKey());
      const signers = Array.from({ length: n }, () => newSigner(hybrid));
      const policy: Policy = {
        mintWindowSecs: 86_400n,
        mintWindowLimit: parseAmount(limit),
        supplyCap: parseAmount(cap),
        timelockSecs: BigInt(timelock),
        proposalTtlSecs: 7n * 86_400n,
      };

      await doStep(async () => {
        await Promise.all([chain.fund(issuer.publicKey()), chain.fund(holder.publicKey())]);
        return { hash: undefined };
      }, () => `issuer ${issuer.publicKey().slice(0, 8)}…, holder ${holder.publicKey().slice(0, 8)}…`);
      await doStep(() => deploy.setIssuerFlags(chain, issuer, true));
      await doStep(() => deploy.openTrustline(chain, holder, asset));
      const sac = await doStep(() => deploy.deploySac(chain, payer, asset), (r) => r.id);
      await doStep(async () => {
        if (await deploy.wasmInstalled(chain, WASM_HASH)) return { hash: undefined, wasmHash: WASM_HASH };
        const wasm = new Uint8Array(await (await fetch('ballast_governor.wasm')).arrayBuffer());
        return deploy.uploadWasm(chain, payer, wasm);
      }, (r) => `code ${r.wasmHash.slice(0, 12)}…`);
      const g = await doStep(() => deploy.deployGovernor(chain, payer, WASM_HASH, sac.id, signers, k, policy), (r) => r.id);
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
    } catch {
      // The failing step shows its own error.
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
        <div style={{ display: 'grid', gap: 8 }}>
          <label>
            Asset code
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          </label>
          <div className="row">
            <label>
              Signers (ML-DSA-65)
              <input type="number" min={1} max={10} value={n} onChange={(e) => setN(Number(e.target.value))} style={{ width: 96 }} />
            </label>
            <label>
              Approvals needed
              <input type="number" min={1} max={n} value={k} onChange={(e) => setK(Number(e.target.value))} style={{ width: 96 }} />
            </label>
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={hybrid} onChange={(e) => setHybrid(e.target.checked)} /> Hybrid: each signer also needs an Ed25519 signature
          </label>
        </div>
        <div style={{ display: 'grid', gap: 8 }}>
          <label>
            Mint limit per 24 h
            <input value={limit} onChange={(e) => setLimit(e.target.value)} />
          </label>
          <label>
            Supply cap
            <input value={cap} onChange={(e) => setCap(e.target.value)} />
          </label>
          <label>
            Timelock on admin, policy and signer changes (seconds; 172800 = 48 h in production)
            <input type="number" min={0} value={timelock} onChange={(e) => setTimelock(Number(e.target.value))} />
          </label>
        </div>
      </div>
      <div className="row" style={{ marginTop: 16 }}>
        <button className="primary" disabled={!valid || running} onClick={run}>
          {running ? 'Running…' : 'Run on testnet'}
        </button>
        <small>Fees are paid by a testnet account this browser creates; it has no authority over the asset.</small>
      </div>

      {steps.length > 0 && (
        <ol className="steps">
          {steps.map((s) => (
            <li key={s.label} className={s.state === 'todo' ? '' : s.state}>
              <div>
                {s.label}
                {s.detail && <div className={s.state === 'err' ? 'fail' : 'small mono'}>{s.detail}</div>}
              </div>
              <Tx hash={s.hash} explorer={EX} />
            </li>
          ))}
        </ol>
      )}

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
