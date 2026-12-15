// Issuer Control Report: who can mint, freeze, claw back or change the rules of a Stellar
// asset, and which kind of key each of those powers rests on. Read-only; every finding
// comes from Horizon (classic account state) or Stellar RPC (the asset's SAC).
import { short } from './governor.ts';
import { Account, Address, Asset, BASE_FEE, Contract, Keypair, Networks, TransactionBuilder, contract, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';

export interface ReportNet {
  name: 'public' | 'testnet';
  horizon: string;
  /** Public Horizon mirrors, read only when `horizon` fails or rate-limits; evidence links always use `horizon`. */
  horizonMirrors?: string[];
  /** Several public RPCs; calls rotate across them to stay under rate limits, and fail over on errors. */
  rpc: string[];
  passphrase: string;
  explorer: string;
}

export const MAINNET: ReportNet = {
  name: 'public',
  horizon: 'https://horizon.stellar.org',
  horizonMirrors: [],
  rpc: ['https://mainnet.sorobanrpc.com', 'https://soroban-rpc.mainnet.stellar.gateway.fm', 'https://rpc.lightsail.network'],
  passphrase: Networks.PUBLIC,
  explorer: 'https://stellar.expert/explorer/public',
};

export const TESTNET_REPORT: ReportNet = {
  name: 'testnet',
  horizon: 'https://horizon-testnet.stellar.org',
  rpc: ['https://soroban-testnet.stellar.org'],
  passphrase: Networks.TESTNET,
  explorer: 'https://stellar.expert/explorer/testnet',
};

/** Wasm hash of the current Ballast Governor release; older builds are reported as custom contracts. */
export const BALLAST_WASM: Record<string, string> = {
  'faa84a6826460a4b9c036de134429d79a9570d7fb5fa9fda3d3c210871657c5e': 'ballast-governor 0.5.0',
};

export type SignerType = 'ed25519_public_key' | 'sha256_hash' | 'preauth_tx' | 'ed25519_signed_payload';

export interface ClassicSigner {
  key: string;
  weight: number;
  type: SignerType;
}

export interface Authority {
  kind: 'account' | 'contract' | 'missing';
  address: string;
  role: string;
  /** Fewest keys that together can act; 0 when nobody can. */
  minKeys: number;
  /** Keys that could take part in acting. */
  keys: { key: string; weight: number; type: string }[];
  threshold?: number;
  /** True when some way to act needs only Ed25519 signatures, which a quantum computer could forge. */
  quantumExposed: boolean;
  summary: string;
  wasmHash?: string;
  governor?: { release: string; threshold: number; signers: number; hybrid: number; policy: Record<string, string> };
  /** One-level read of a custom admin contract: its spec and the addresses its role getters return. */
  inspection?: Inspection;
}

export interface RoleHolder {
  /** Getter that returned the holder, e.g. get_owner. */
  name: string;
  address: string;
  kind: 'account' | 'missing' | 'contract';
  summary: string;
  minKeys?: number;
  quantumExposed?: boolean;
  wasmHash?: string;
}

export interface Inspection {
  codeHash: string;
  functions: string[];
  /** The code can change: the spec exports an upgrade entry point, or a CAP-85 code owner can replace it. */
  upgradeable: boolean;
  roles: RoleHolder[];
  /** Owner of the CAP-85 external reference the contract runs; it can replace the code. */
  codeOwner?: RoleHolder;
  /** Other scanned assets whose admin runs the same code (set by scripts/scan.ts). */
  sharedWith?: number;
}

/** Zero-argument getters read as role holders; nothing else is guessed. */
const ROLE_GETTER = /^(get_)?(owner|admin|pauser|blocklister|minter|manager|operator|guardian|governance|controller|administrator|authorizer|pending_owner|pending_admin)s?$/;

const isAddr = (t: xdr.ScSpecTypeDef) => t.type === 'scSpecTypeAddress';
const isAddrOrNone = (t: xdr.ScSpecTypeDef) => isAddr(t) || (t.type === 'scSpecTypeOption' && isAddr(t.option.valueType));
const isHash32 = (t: xdr.ScSpecTypeDef) => t.type === 'scSpecTypeBytesN' && t.bytesN.n === 32;

/** Facts read from a contract spec: exported names, upgrade entry points, and role getters. */
export function specFacts(spec: contract.Spec): { functions: string[]; upgradeable: boolean; roleGetters: string[] } {
  const fns = spec.funcs().map((f) => ({ name: f.name.toString(), inputs: f.inputs.map((i) => i.type), outputs: f.outputs }));
  return {
    functions: fns.map((f) => f.name).sort(),
    upgradeable: fns.some((f) => f.name === 'upgrade' || (f.name.includes('upgrade') && f.inputs.some(isHash32))),
    roleGetters: fns.filter((f) => ROLE_GETTER.test(f.name) && !f.inputs.length && f.outputs.length === 1 && isAddrOrNone(f.outputs[0])).map((f) => f.name),
  };
}

/** "custom contract (exports upgrade; owner, pauser: one Ed25519 key)", from inspected facts only. */
export function inspectionSummary(i: Inspection): string {
  const groups = new Map<string, { labels: string[]; summary: string }>();
  for (const r of i.roles) {
    const g = groups.get(r.address) ?? { labels: [], summary: r.summary };
    const label = r.name.replace(/^get_/, '');
    if (!g.labels.includes(label)) g.labels.push(label);
    groups.set(r.address, g);
  }
  const code = i.codeOwner ? `code can be replaced by its code owner, ${i.codeOwner.summary}` : i.upgradeable ? 'exports upgrade' : 'no upgrade function';
  const parts = [code, ...[...groups.values()].map((g) => `${g.labels.join(', ')}: ${g.summary}`)];
  return `custom contract (${parts.join('; ')})`;
}

export interface Power {
  id: 'mint' | 'freeze' | 'clawback' | 'rules';
  label: string;
  enabled: boolean;
  note: string;
  holders: Authority[];
}

export type Level = 'fixed' | 'pq-governed' | 'single-key' | 'multisig' | 'custom-contract' | 'no-issuer';

export interface Report {
  asset: { code: string; issuer: string; contract: string };
  network: string;
  /** False when Horizon knows no such asset and its SAC is not deployed: the verdict then describes the issuer account only. */
  exists: boolean;
  /** Native XLM: no issuer account; `asset.issuer` is "native". */
  native?: boolean;
  at: string;
  ledger?: number;
  homeDomain?: string;
  holders?: number;
  supply?: string;
  flags: { authRequired: boolean; authRevocable: boolean; authImmutable: boolean; clawbackEnabled: boolean };
  /** Issuer for medium operations (mint, clawback, flags), counting the high threshold's power to rewrite medium. */
  issuer: Authority;
  /** Issuer for low operations (freeze), counting the high threshold likewise. */
  issuerLow: Authority;
  /** Issuer at its high threshold: needed to change signers (and so to lock it). */
  issuerHigh: Authority;
  sac: { deployed: boolean; admin?: Authority; adminIsIssuer?: boolean };
  powers: Power[];
  level: Level;
  headline: string;
  quantumExposed: boolean;
  /** Caveats about signer types the verdict depends on (absent in older snapshots). */
  notes?: string[];
  evidence: { label: string; url: string }[];
}

export interface HorizonAccount {
  sequence?: string;
  signers: ClassicSigner[];
  thresholds: { low_threshold: number; med_threshold: number; high_threshold: number };
  flags: { auth_required: boolean; auth_revocable: boolean; auth_immutable: boolean; auth_clawback_enabled: boolean };
  home_domain?: string;
}


/** Fewest signers whose weights reach `threshold` (Stellar needs at least weight 1). */
export function minSigners(signers: { weight: number }[], threshold: number): number {
  const need = Math.max(threshold, 1);
  const ws = signers.map((s) => s.weight).filter((w) => w > 0).sort((a, b) => b - a);
  let sum = 0;
  for (let i = 0; i < ws.length; i++) {
    sum += ws[i];
    if (sum >= need) return i + 1;
  }
  return 0;
}

export function accountAuthority(address: string, acct: HorizonAccount | null, level: 'low' | 'med' | 'high', role: string): Authority {
  if (!acct) {
    // Anyone can recreate a merged account (CreateAccount): its own key then has master weight 1 and thresholds 0.
    return {
      kind: 'missing',
      address,
      role,
      minKeys: 1,
      keys: [{ key: address, weight: 1, type: 'ed25519_public_key' }],
      threshold: 0,
      quantumExposed: true,
      summary: 'no account on the ledger (merged or never created): anyone can create it, then its own Ed25519 key signs alone',
    };
  }
  const threshold = acct.thresholds[`${level}_threshold` as const];
  const weighted = acct.signers.filter((s) => s.weight > 0);
  // A pre-authorised tx applies one pre-set transaction whose content is unknown (only its hash is on
  // chain), so it counts towards the threshold like a signer; it is not a key that can sign anything else.
  const keys = weighted.filter((s) => s.type !== 'preauth_tx');
  const pre = weighted.length - keys.length;
  const k = minSigners(weighted, threshold);
  const kKeys = minSigners(keys, threshold);
  const n = keys.length;
  const hx = keys.filter((s) => s.type === 'sha256_hash').length;
  // A set with hash-preimage signers is described as signers, never as (Ed25519) keys.
  const noun = hx ? 'signers' : 'keys';
  const tag = hx ? ` (${hx} hash-preimage signer${hx > 1 ? 's' : ''})` : '';
  const solo = keys.filter((s) => s.weight >= Math.max(threshold, 1));
  const equal = keys.every((s) => s.weight === keys[0].weight);
  let byKeys = '';
  if (kKeys === 1 && n === 1) byKeys = `one ${keyKind(keys[0].type)}`;
  else if (kKeys === 1 && solo.length === 1) byKeys = `one ${keyKind(solo[0].type)} alone (${n} signers in total)`;
  else if (kKeys === 1) byKeys = (solo.length === n ? `any one of ${n} ${noun}` : `any one of ${solo.length} ${noun} (${n} signers in total)`) + tag;
  else if (kKeys > 1) byKeys = (equal ? `${kKeys} of ${n} ${noun}` : `at least ${kKeys} of ${n} ${noun} (weights differ)`) + tag;
  let summary: string;
  const preTx = 'a pre-authorised transaction (content unknown)';
  if (k === 0) summary = 'locked: no key combination reaches the threshold';
  else if (kKeys === k) summary = byKeys + (pre ? ` (+${pre} pre-authorised tx)` : '');
  else summary = (k === 1 ? preTx : `${k} signers including ${preTx}`) + (byKeys ? `, or ${byKeys}` : '');
  // Only Ed25519 keys that reach the threshold by themselves are exposed: hash-preimage and pre-authorised
  // transaction signers do not rest on Ed25519 (they are not post-quantum signatures either).
  const ed = keys.filter((s) => isEd(s.type));
  return {
    kind: 'account',
    address,
    role,
    minKeys: k,
    keys: weighted,
    threshold,
    quantumExposed: minSigners(ed, threshold) > 0,
    summary,
  };
}

const can = (a?: Authority): a is Authority => !!a && a.minKeys > 0;

/** The reachable authority that needs fewer keys; exposed if either route is. */
function fewer(a?: Authority, b?: Authority): Authority | undefined {
  const r = [a, b].filter(can);
  if (!r.length) return undefined;
  const best = r.reduce((x, y) => (y.minKeys < x.minKeys ? y : x));
  return { ...best, quantumExposed: r.some((x) => x.quantumExposed) };
}

/** Both steps are needed: the one needing more keys, only if both are reachable; exposed only if both are. */
function harder(a?: Authority, b?: Authority): Authority | undefined {
  if (!can(a) || !can(b)) return undefined;
  const best = b.minKeys > a.minKeys ? b : a;
  return { ...best, quantumExposed: a.quantumExposed && b.quantumExposed };
}

/**
 * Authority for an operation at `level`. The high threshold can rewrite the lower thresholds
 * (SetOptions), so whichever of `level` and high needs fewer keys counts. The medium threshold
 * cannot change the low one, so it adds nothing to a low operation.
 */
export function effective(address: string, acct: HorizonAccount | null, level: 'low' | 'med' | 'high', role: string): Authority {
  const own = accountAuthority(address, acct, level, role);
  if (level === 'high') return own;
  const best = fewer(own, accountAuthority(address, acct, 'high', role));
  if (!best) return own;
  return best.threshold === own.threshold && best.minKeys === own.minKeys ? best : { ...best, summary: `${best.summary}, via the high threshold` };
}

const keyKind = (t: string) =>
  t === 'ed25519_public_key' ? 'Ed25519 key' : t === 'sha256_hash' ? 'hash-preimage signer' : t === 'preauth_tx' ? 'pre-authorised transaction' : 'signed-payload key';

/** Ed25519 signer types: a plain key, or a key signing a payload (CAP-40). */
const isEd = (t: string) => t === 'ed25519_public_key' || t === 'ed25519_signed_payload';

/** True when one Ed25519 key reaches this account authority's threshold by itself (scan.ts counts these). */
export const soloEd25519 = (a: Authority) => a.kind === 'account' && a.keys.some((k) => isEd(k.type) && k.weight >= Math.max(a.threshold ?? 0, 1));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Reporter {
  private servers: rpc.Server[];
  private turn = 0;
  constructor(readonly net: ReportNet = MAINNET) {
    this.servers = net.rpc.map((u) => new rpc.Server(u));
  }

  private get server(): rpc.Server {
    return this.servers[this.turn++ % this.servers.length];
  }

  /** Pause before the next try; grows with each attempt. */
  backoffMs = 300;

  /**
   * One RPC call, moved to the next server on any error (rate limit, 5xx, network). Bounded: at most
   * max(2, servers) tries. A definite answer such as "not found" must be returned by `f`, not thrown.
   */
  private async rpcTry<T>(f: (s: rpc.Server) => Promise<T>): Promise<T> {
    const tries = Math.max(2, this.servers.length);
    let last: unknown;
    for (let i = 0; i < tries; i++) {
      try {
        return await f(this.server);
      } catch (e) {
        last = e;
        if (i + 1 < tries) await sleep(this.backoffMs * (i + 1));
      }
    }
    throw last;
  }

  /** GET from Horizon, then its mirrors, on a network error, 429 or 5xx. Any other status is an answer. */
  private async horizonGet(path: string): Promise<Response> {
    const bases = [this.net.horizon, ...(this.net.horizonMirrors ?? [])];
    const tries = Math.max(2, bases.length);
    let last: unknown;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(`${bases[i % bases.length]}${path}`);
        if (r.status !== 429 && r.status < 500) return r;
        last = new Error(`horizon ${r.status} for ${path}`);
      } catch (e) {
        last = e;
      }
      if (i + 1 < tries) await sleep(this.backoffMs * (i + 1));
    }
    throw last;
  }

  async account(address: string): Promise<HorizonAccount | null> {
    const r = await this.horizonGet(`/accounts/${address}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`horizon ${r.status} for ${address}`);
    return (await r.json()) as HorizonAccount;
  }

  /** `found`: Horizon has a record for this asset (some trustline, balance or contract holding exists). */
  async assetStats(code: string, issuer: string): Promise<{ found: boolean; holders?: number; supply?: string }> {
    const r = await this.horizonGet(`/assets?asset_code=${code}&asset_issuer=${issuer}`);
    // Existence decides the verdict's wording, so a failed read is an error, not "no such asset".
    if (!r.ok) throw new Error(`horizon ${r.status} for asset ${code}`);
    const rec = (await r.json())._embedded?.records?.[0];
    if (!rec) return { found: false };
    const classic = Number(rec.balances?.authorized ?? 0) + Number(rec.balances?.authorized_to_maintain_liabilities ?? 0);
    return {
      found: true,
      holders: (rec.accounts?.authorized ?? 0) + (rec.accounts?.authorized_to_maintain_liabilities ?? 0) + (rec.num_contracts ?? 0),
      supply: (classic + Number(rec.contracts_amount ?? 0)).toFixed(7),
    };
  }

  /** Read-only simulation that rotates RPC endpoints and returns null on failure (net.ts's Chain.view throws). */
  private async view(contractId: string, method: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal | null> {
    const src = new Account(Keypair.random().publicKey(), '0');
    const tx = new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: this.net.passphrase })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await this.rpcTry((s) => s.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim) || !sim.result) return null;
    return sim.result.retval;
  }

  async sacDeployed(contractId: string): Promise<boolean> {
    return this.rpcTry((s) =>
      s.getContractInstance(contractId).then(
        () => true,
        (e) => {
          // Only "not found" means not deployed; network errors must not read as a finding.
          if (String((e as Error)?.message).includes('Could not obtain contract instance')) return false;
          throw e;
        },
      ),
    );
  }

  async latestLedger(): Promise<number | undefined> {
    return this.rpcTry((s) => s.getLatestLedger()).then(
      (l) => l.sequence,
      () => undefined,
    );
  }

  /** Wasm hash a contract runs, resolving CAP-85 external references; notes who can swap the code. */
  async code(id: string): Promise<{ wasmHash?: string; codeOwner?: string }> {
    try {
      const exe = (await this.rpcTry((s) => s.getContractInstance(id))).executable;
      if (exe.type === 'contractExecutableWasm') return { wasmHash: Buffer.from(exe.wasmHash.toBytes()).toString('hex') };
      if (exe.type === 'contractExecutableExternalRef') {
        const h = await this.rpcTry((s) => s.getExternalRefWasmHash(exe.externalRef));
        return { wasmHash: Buffer.from(h).toString('hex'), codeOwner: Address.fromScAddress(exe.externalRef.executableOwner).toString() };
      }
    } catch {
      // Archived or unreadable instance: reported as a custom contract.
    }
    return {};
  }

  private specs = new Map<string, Promise<contract.Spec>>();

  /** Contract spec of a Wasm, cached by hash (several assets share admin code). */
  async spec(wasmHash: string): Promise<contract.Spec> {
    let p = this.specs.get(wasmHash);
    if (!p) {
      p = this.rpcTry((s) => s.getContractWasmByHash(wasmHash, 'hex')).then((w) => contract.Spec.fromWasm(w));
      this.specs.set(wasmHash, p);
      p.catch(() => this.specs.delete(wasmHash));
    }
    return p;
  }

  /**
   * One level into a custom contract: its exported functions, whether it can replace its code, and
   * who its role getters name. Accounts are resolved to keys; contracts only to their code hash.
   * Best-effort: any read failure returns undefined; a getter that errors or returns None is skipped.
   */
  async inspect(id: string, wasmHash: string, codeOwner?: string): Promise<Inspection | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const facts = specFacts(await this.spec(wasmHash));
        const roles: RoleHolder[] = [];
        for (const name of facts.roleGetters) {
          const v = await this.view(id, name);
          if (!v || v.type !== 'scvAddress') continue;
          const role = await this.holder(name, Address.fromScVal(v).toString());
          if (role) roles.push(role);
        }
        // A CAP-85 code owner can swap the code, so the contract counts as upgradeable whatever it exports.
        const owner = codeOwner ? await this.holder('code owner', codeOwner) : undefined;
        return { codeHash: wasmHash, functions: facts.functions, upgradeable: facts.upgradeable || !!codeOwner, roles, ...(owner ? { codeOwner: owner } : {}) };
      } catch {
        // Public RPCs rate-limit: one retry after a pause, then give up without failing the report.
        if (attempt === 0) await new Promise((r) => setTimeout(r, this.retryMs));
      }
    }
    return undefined;
  }

  /** Accounts resolve to their keys (medium threshold, as Soroban authorises them); contracts only to their code hash. */
  private async holder(name: string, address: string): Promise<RoleHolder | undefined> {
    if (address.startsWith('G')) {
      const a = effective(address, await this.account(address), 'med', name);
      return { name, address, kind: a.kind as RoleHolder['kind'], summary: a.summary, minKeys: a.minKeys, quantumExposed: a.quantumExposed };
    }
    if (address.startsWith('C')) {
      const { wasmHash: h } = await this.code(address);
      const release = h ? BALLAST_WASM[h] : undefined;
      const summary = release ? `contract running ${release} code` : h ? `contract with code ${h.slice(0, 8)}…` : 'contract (code not readable)';
      return { name, address, kind: 'contract', summary, ...(h ? { wasmHash: h } : {}) };
    }
    return undefined;
  }

  /** Pause before retrying an inspection read. */
  retryMs = 1500;

  /** `sac`: the asset contract this admin is expected to govern. */
  async contractAuthority(id: string, role: string, sac?: string): Promise<Authority> {
    const { wasmHash, codeOwner } = await this.code(id);
    // Code behind a CAP-85 reference can be swapped by its owner, so it is not trusted as Ballast.
    const release = wasmHash && !codeOwner ? BALLAST_WASM[wasmHash] : undefined;
    if (release) {
      const v = await this.view(id, 'config');
      // An RPC failure must not read as a finding; the caller retries.
      if (!v) throw new Error(`could not read the config of ${id}`);
      const cfg = scValToNative(v);
      // A governor configured for another asset cannot call this SAC's admin functions.
      if (sac && cfg.asset !== sac) {
        return { kind: 'contract', address: id, role, minKeys: 1, keys: [], quantumExposed: false, wasmHash, summary: 'Ballast Governor configured for a different asset: review it' };
      }
      const signers = cfg.signers as { ed25519_pk?: Buffer }[];
      const hybrid = signers.filter((s) => s.ed25519_pk).length;
      const p = cfg.policy;
      // Mint, freeze and clawback need the operational threshold, the lower of the two.
      const op = Number(cfg.operational_threshold);
      const ctl = Number(cfg.control_threshold);
      return {
        kind: 'contract',
        address: id,
        role,
        minKeys: op,
        keys: [],
        quantumExposed: false,
        wasmHash,
        summary:
          signers.length === 1
            ? `Ballast Governor: 1 of 1: a single ML-DSA-65 key${hybrid ? ' (hybrid)' : ''}`
            : `Ballast Governor: ${op} of ${signers.length} ML-DSA-65 signers${hybrid ? ` (${hybrid} hybrid)` : ''}${ctl !== op ? `, ${ctl} of ${signers.length} for admin, policy and signer changes` : ''}`,
        governor: {
          release,
          threshold: op,
          signers: signers.length,
          hybrid,
          policy: {
            mintWindowSecs: String(p.mint_window_secs),
            mintWindowLimit: String(p.mint_window_limit),
            supplyCap: String(p.supply_cap),
            timelockSecs: String(p.timelock_secs),
          },
        },
      };
    }
    const inspection = wasmHash ? await this.inspect(id, wasmHash, codeOwner) : undefined;
    return {
      kind: 'contract',
      address: id,
      role,
      minKeys: 1,
      keys: [],
      // Role holders may use classical keys, but what a role can do is up to the contract's code.
      quantumExposed: false,
      wasmHash,
      summary: inspection
        ? inspectionSummary(inspection)
        : codeOwner
          ? `custom contract whose code can be replaced by its code owner ${short(codeOwner)} (CAP-85 reference)`
          : 'custom contract: its code decides; review it',
      ...(inspection ? { inspection } : {}),
    };
  }

  /** `report('XLM', 'native')` describes native lumens; an issued asset coded XLM keeps its G… issuer. */
  async report(code: string, issuer: string): Promise<Report> {
    if (isNative(code, issuer)) return this.nativeReport();
    const asset = new Asset(code, issuer);
    const contract = asset.contractId(this.net.passphrase);
    const [acct, stats, deployed, ledger] = await Promise.all([this.account(issuer), this.assetStats(code, issuer), this.sacDeployed(contract), this.latestLedger()]);
    // Soroban authorises a classic account at its medium threshold.
    const issuerMed = effective(issuer, acct, 'med', 'issuer account');

    let admin: Authority | undefined;
    let adminIsIssuer: boolean | undefined;
    if (deployed) {
      const v = await this.view(contract, 'admin');
      if (!v) throw new Error(`could not read the SAC admin of ${contract}`);
      const adminAddr = Address.fromScVal(v).toString();
      if (adminAddr) {
        adminIsIssuer = adminAddr === issuer;
        if (adminIsIssuer) admin = { ...issuerMed, role: 'SAC admin (the issuer)' };
        else if (adminAddr.startsWith('G')) admin = effective(adminAddr, await this.account(adminAddr), 'med', 'SAC admin account');
        else admin = await this.contractAuthority(adminAddr, 'SAC admin contract', contract);
      }
    }

    const { flags, powers, level, headline, quantumExposed, issuerLow, issuerHigh, notes } = assess(issuer, acct, admin, adminIsIssuer);

    const ex = this.net.explorer;
    return {
      asset: { code, issuer, contract },
      network: this.net.name,
      exists: stats.found || deployed,
      at: new Date().toISOString(),
      ledger,
      homeDomain: acct?.home_domain,
      holders: stats.holders,
      supply: stats.supply,
      flags,
      issuer: issuerMed,
      issuerLow,
      issuerHigh,
      sac: { deployed, admin, adminIsIssuer },
      powers,
      level,
      headline,
      quantumExposed,
      notes,
      evidence: [
        { label: 'Issuer account (Horizon JSON)', url: `${this.net.horizon}/accounts/${issuer}` },
        { label: 'Issuer on StellarExpert', url: `${ex}/account/${issuer}` },
        { label: 'Asset statistics (Horizon JSON)', url: `${this.net.horizon}/assets?asset_code=${code}&asset_issuer=${issuer}` },
        ...(deployed ? [{ label: 'Stellar Asset Contract', url: `${ex}/contract/${contract}` }] : []),
        ...(admin && !adminIsIssuer ? [{ label: 'SAC admin', url: `${ex}/${admin.kind === 'contract' ? 'contract' : 'account'}/${admin.address}` }] : []),
      ],
    };
  }

  /** Native lumens: no issuer account holds any power, and the native SAC has no admin. */
  private async nativeReport(): Promise<Report> {
    const contract = Asset.native().contractId(this.net.passphrase);
    const [deployed, ledger] = await Promise.all([this.sacDeployed(contract), this.latestLedger()]);
    const none: Authority = { kind: 'account', address: 'native', role: 'no issuer', minKeys: 0, keys: [], quantumExposed: false, summary: 'native asset: no issuer account' };
    const power = (id: Power['id'], label: string, note: string): Power => ({ id, label, enabled: false, note, holders: [] });
    const ex = this.net.explorer;
    return {
      asset: { code: 'XLM', issuer: 'native', contract },
      network: this.net.name,
      exists: true,
      native: true,
      at: new Date().toISOString(),
      ledger,
      flags: { authRequired: false, authRevocable: false, authImmutable: false, clawbackEnabled: false },
      issuer: none,
      issuerLow: none,
      issuerHigh: none,
      sac: { deployed },
      powers: [
        power('mint', 'Create new supply', 'no issuer account: no key can create lumens; the supply follows protocol rules'),
        power('freeze', 'Freeze a holder', 'native lumens have no authorization flags: no holder can be frozen'),
        power('clawback', 'Claw back balances', 'native lumens cannot be clawed back'),
        power('rules', 'Change keys, flags or admin', 'no issuer keys or flags, and the native asset contract has no admin; protocol changes need a validator vote'),
      ],
      level: 'fixed',
      headline: 'Native XLM: no issuer; supply follows protocol rules',
      quantumExposed: false,
      notes: [],
      evidence: [
        { label: 'Latest ledger, with total lumens (Horizon JSON)', url: `${this.net.horizon}/ledgers?order=desc&limit=1` },
        { label: 'XLM on StellarExpert', url: `${ex}/asset/XLM` },
        ...(deployed ? [{ label: 'Native asset contract', url: `${ex}/contract/${contract}` }] : []),
      ],
    };
  }
}

/** Native lumens: code XLM with no issuer, or the issuer written as "native". */
export const isNative = (code: string, issuer?: string) => code === 'XLM' && (!issuer || issuer === 'native');

/** Caveats for pre-authorised transaction and hash-preimage signers of one account; `who` starts the sentence. */
function signerNotes(who: string, all: { key: string; weight: number; type: string }[]): string[] {
  const signers = all.filter((s) => s.weight > 0);
  const pre = signers.filter((s) => s.type === 'preauth_tx');
  const hash = signers.filter((s) => s.type === 'sha256_hash');
  const notes: string[] = [];
  if (pre.length)
    notes.push(
      `${who} has ${pre.length} pre-authorised transaction signer${pre.length > 1 ? 's' : ''} (${pre.map((s) => short(s.key)).join(', ')}): for each, only its hash is on the ledger, so what the transaction does is unknown: it could create supply, freeze, or change signers and flags. Ballast counts it at its full weight wherever it reaches a threshold, alone or with keys, so the account is not reported as locked while the transaction can reach a threshold; when it reaches a threshold alone the verdict is "one key can act", the most severe level, because no further signature is needed. It is not an Ed25519 key, so it is not counted as quantum-exposed. It is removed when its transaction is applied; the ledger does not show whether that transaction has expired.`,
    );
  if (hash.length)
    notes.push(
      `${who} has ${hash.length} hash-preimage signer${hash.length > 1 ? 's' : ''} (${hash.map((s) => short(s.key)).join(', ')}). Whoever knows the preimage can sign; it does not rely on Ed25519, so it is not counted as quantum-exposed, but it is not a post-quantum signature scheme either. The preimage becomes public in the first transaction it signs, and anyone can then sign with it until the signer is removed.`,
    );
  return notes;
}

const VERB: Record<Power['id'], string> = { mint: 'create supply', freeze: 'freeze holders', clawback: 'claw back balances', rules: 'change the rules' };

/**
 * Pure part of the report: which authorities hold which power, and the verdict.
 * `admin` is the resolved SAC admin when the SAC is deployed.
 */
export function assess(issuer: string, acct: HorizonAccount | null, admin: Authority | undefined, adminIsIssuer: boolean | undefined) {
  const flags = {
    authRequired: !!acct?.flags.auth_required,
    authRevocable: !!acct?.flags.auth_revocable,
    authImmutable: !!acct?.flags.auth_immutable,
    clawbackEnabled: !!acct?.flags.auth_clawback_enabled,
  };
  // A merged issuer is assessed as the account anyone can recreate: master weight 1, thresholds 0, no flags.
  const issuerLow = effective(issuer, acct, 'low', 'issuer account');
  const issuerMed = effective(issuer, acct, 'med', 'issuer account');
  const issuerHigh = effective(issuer, acct, 'high', 'issuer account');
  const uniq = (list: (Authority | undefined)[]) => list.filter(can);
  // A SAC admin that is the issuer adds no new path beyond the issuer itself.
  const adminPath = admin && !adminIsIssuer ? admin : undefined;
  // The issuer administers the SAC when it is deployed with the issuer as admin, or once anyone deploys it.
  const issuerAdmin = adminIsIssuer !== false;
  const sacLater = admin === undefined ? ' once anyone deploys the SAC' : '';

  const mintHolders = uniq([issuerMed, adminPath]);
  // Freezing: SetTrustLineFlags at low, or SAC set_authorized at medium when the issuer is the SAC admin.
  const freezeStep = fewer(issuerLow, issuerAdmin ? issuerMed : undefined);
  // Without AUTH_IMMUTABLE the issuer can first set AUTH_REVOCABLE (medium); both steps must be reachable.
  const issuerFreeze = flags.authRevocable ? freezeStep : !flags.authImmutable ? harder(issuerMed, freezeStep) : undefined;
  // A separate SAC admin freezes with set_authorized(false), which the SAC allows only while the issuer has
  // AUTH_REVOCABLE (soroban-env-host balance.rs write_authorization). The issuer can turn it on at medium.
  const lateAdmin = !flags.authRevocable && !flags.authImmutable && can(issuerMed) && can(adminPath);
  const adminFreeze = flags.authRevocable
    ? adminPath
    : lateAdmin
      ? { ...adminPath!, role: `${adminPath!.role}, once the issuer turns on AUTH_REVOCABLE`, quantumExposed: adminPath!.quantumExposed && issuerMed.quantumExposed }
      : undefined;
  const freezeHolders = uniq([issuerFreeze, adminFreeze]);
  const clawHolders = flags.clawbackEnabled ? uniq([issuerMed, adminPath]) : [];
  // Flags and the SAC's set_admin (when the issuer is its admin) need medium; signers and thresholds need high.
  const issuerRules = !flags.authImmutable || issuerAdmin ? issuerMed : issuerHigh;
  const rulesHolders = uniq([issuerRules, adminPath]);
  const rulesNote = [
    flags.authImmutable ? 'flags are immutable' : can(issuerMed) ? 'flags at the issuer medium threshold' : 'the issuer can no longer change its flags',
    issuerAdmin
      ? can(issuerMed)
        ? `SAC set_admin at the issuer medium threshold${sacLater}`
        : 'nobody can call SAC set_admin'
      : can(adminPath)
        ? 'SAC set_admin only by the SAC admin'
        : 'nobody can call SAC set_admin',
    can(issuerHigh) ? 'signers and thresholds at the high threshold' : 'the issuer signers and thresholds can no longer change',
  ].join('; ');

  const powers: Power[] = [
    {
      id: 'mint',
      label: 'Create new supply',
      enabled: mintHolders.length > 0,
      note: !mintHolders.length
        ? 'nobody can issue more: supply is fixed'
        : can(issuerMed)
          ? 'a payment from the issuer creates supply' + (can(adminPath) ? '; the SAC admin can also call mint()' : '')
          : 'the issuer key is locked; only the SAC admin can call mint()',
      holders: mintHolders,
    },
    {
      id: 'freeze',
      label: 'Freeze a holder',
      enabled: freezeHolders.length > 0,
      note: flags.authRevocable
        ? freezeHolders.length
          ? 'AUTH_REVOCABLE is set'
          : 'AUTH_REVOCABLE is set, but no key or contract can sign a freeze'
        : flags.authImmutable
          ? 'AUTH_REVOCABLE is off and flags are immutable: holders cannot be frozen'
          : issuerFreeze
            ? `AUTH_REVOCABLE is off, but the issuer can turn it on (medium threshold) and then freeze${lateAdmin ? '; the SAC admin can freeze once it is on' : ''}`
            : lateAdmin
              ? 'AUTH_REVOCABLE is off, but the issuer can turn it on (medium threshold), after which the SAC admin can freeze'
              : 'AUTH_REVOCABLE is off and the issuer can no longer turn it on',
      holders: freezeHolders,
    },
    {
      id: 'clawback',
      label: 'Claw back balances',
      enabled: clawHolders.length > 0,
      note: flags.clawbackEnabled
        ? clawHolders.length
          ? 'AUTH_CLAWBACK_ENABLED is set (for trustlines opened after it)'
          : 'AUTH_CLAWBACK_ENABLED is set, but no key or contract can sign a clawback'
        : flags.authImmutable
          ? 'clawback is off and flags are immutable; trustlines opened while it was on (if ever) keep it'
          : can(issuerMed)
            ? 'clawback is off; the issuer could enable it for trustlines opened later. Trustlines opened while it was on (if ever) keep it'
            : 'clawback is off and the issuer can no longer enable it; trustlines opened while it was on (if ever) keep it',
      holders: clawHolders,
    },
    {
      id: 'rules',
      label: 'Change keys, flags or admin',
      enabled: rulesHolders.length > 0,
      note: rulesNote,
      holders: rulesHolders,
    },
  ];

  const active = powers.filter((p) => p.enabled).flatMap((p) => p.holders);
  // A merged issuer's own Ed25519 key regains every classic power once anyone recreates the account.
  const quantumExposed = !acct || active.some((a) => a.quantumExposed);
  const soloKey = (a: Authority) => a.kind !== 'contract' && a.minKeys === 1;
  let level: Level;
  let headline: string;
  if (!acct) {
    level = 'no-issuer';
    headline = `Issuer account is not on the ledger (merged or never created): anyone can create it, and its own Ed25519 key (${short(issuer)}) can then mint, freeze and change the rules again`;
  } else if (!active.length) {
    level = 'fixed';
    headline = 'Locked: no key or contract can mint, freeze, claw back or change the rules';
  } else if (active.every((a) => a.governor)) {
    level = 'pq-governed';
    headline = `Post-quantum governed: ${active[0].summary}`;
  } else if (active.every((a) => a.kind === 'contract')) {
    // Only when no account can act: an unlocked issuer (even one not on Ed25519 alone) is never hidden behind the contract.
    level = 'custom-contract';
    headline = 'Controlled by a custom contract; review its code';
  } else if (active.some(soloKey)) {
    level = 'single-key';
    const who = active.find(soloKey)!;
    // Name the powers this one key holds: supply, freeze and rules can sit at different thresholds.
    const held = powers.filter((p) => p.enabled && p.holders.some((h) => soloKey(h) && h.address === who.address)).map((p) => VERB[p.id]);
    const list = held.length > 1 ? `${held.slice(0, -1).join(', ')} and ${held.at(-1)}` : held[0];
    headline = `${who.summary[0].toUpperCase()}${who.summary.slice(1)} (${short(who.address)}) can ${list}`;
  } else {
    level = 'multisig';
    const a = active.find((x) => x.kind !== 'contract')!;
    const types = new Set(a.keys.map((k) => k.type));
    headline = types.has('sha256_hash')
      ? `Multisig with a hash-preimage signer: ${a.summary}`
      : types.has('preauth_tx')
        ? `Multisig with a pre-authorised transaction: ${a.summary}`
        : `Classical multisig: ${a.summary}`;
  }

  // Signer types whose effect the verdict cannot see from the ledger, on the issuer and on a separate G… SAC admin.
  const notes = signerNotes('The issuer', acct?.signers ?? []);
  if (adminPath?.kind === 'account') notes.push(...signerNotes(`The SAC admin account (${short(adminPath.address)})`, adminPath.keys));
  // AUTH_REQUIRED: a new trustline holds nothing until authorized (AllowTrust/SetTrustLineFlags at low, or SAC set_authorized).
  if (flags.authRequired) {
    const approvers = uniq([freezeStep, adminPath]);
    notes.push(
      `AUTH_REQUIRED is set: new holders need the issuer's approval (trustline authorization, low threshold) before they can hold the asset. ` +
        (approvers.length
          ? `Who can approve: ${approvers.map((a) => `${a.role}: ${a.summary} (${short(a.address)})`).join('; ')}.`
          : 'No key or contract can give that approval, so new trustlines stay unauthorized.'),
    );
  }

  return { flags, powers, level, headline, quantumExposed, issuer: issuerMed, issuerLow, issuerHigh, notes };
}
