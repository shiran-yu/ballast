// Issuer Control Report: who can mint, freeze, claw back or change the rules of a Stellar
// asset, and which kind of key each of those powers rests on. Read-only; every finding
// comes from Horizon (classic account state) or Stellar RPC (the asset's SAC).
import { short } from './governor.ts';
import { Account, Address, Asset, BASE_FEE, Contract, Keypair, Networks, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';

export interface ReportNet {
  name: 'public' | 'testnet';
  horizon: string;
  /** Several public RPCs; calls rotate across them to stay under rate limits. */
  rpc: string[];
  passphrase: string;
  explorer: string;
}

export const MAINNET: ReportNet = {
  name: 'public',
  horizon: 'https://horizon.stellar.org',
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

/** Wasm hashes of released Ballast Governor builds; an admin running one of these is recognised. */
export const BALLAST_WASM: Record<string, string> = {
  '35273b653de70c9bc6d58219f5f5e82259368f4ed985298362e470e49cda1448': 'ballast-governor 0.3.0',
  '2cc33c89848d95ec37e361cc6d2e45c4f974f28a4ec0349838bb2b5d4d1a2bf4': 'ballast-governor 0.2.0',
  '5af9be31c8ed4ae3121cb39cf8df04b85f9aced9c2445464e06a487fedf23dc5': 'ballast-governor 0.1.0',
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
  /** True when every way to act needs only Ed25519 (or other classical) signatures. */
  quantumExposed: boolean;
  summary: string;
  wasmHash?: string;
  governor?: { release: string; threshold: number; signers: number; hybrid: number; policy: Record<string, string> };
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
  at: string;
  ledger?: number;
  homeDomain?: string;
  holders?: number;
  supply?: string;
  flags: { authRequired: boolean; authRevocable: boolean; authImmutable: boolean; clawbackEnabled: boolean };
  issuer: Authority;
  /** Issuer at its high threshold: needed to change signers (and so to lock it). */
  issuerHigh: Authority;
  sac: { deployed: boolean; admin?: Authority; adminIsIssuer?: boolean };
  powers: Power[];
  level: Level;
  headline: string;
  quantumExposed: boolean;
  evidence: { label: string; url: string }[];
}

export interface HorizonAccount {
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
    return { kind: 'missing', address, role, minKeys: 0, keys: [], quantumExposed: false, summary: 'account does not exist (merged)' };
  }
  const threshold = acct.thresholds[`${level}_threshold` as const];
  const keys = acct.signers.filter((s) => s.weight > 0);
  const k = minSigners(keys, threshold);
  const n = keys.length;
  let summary: string;
  const solo = keys.filter((s) => s.weight >= Math.max(threshold, 1));
  const equal = keys.every((s) => s.weight === keys[0].weight);
  if (k === 0) summary = 'locked: no key combination reaches the threshold';
  else if (k === 1 && n === 1) summary = `one ${keyKind(keys[0].type)}`;
  else if (k === 1 && solo.length === 1) summary = `one ${keyKind(solo[0].type)} alone (${n} signers in total)`;
  else if (k === 1) summary = solo.length === n ? `any one of ${n} keys` : `any one of ${solo.length} keys (${n} signers in total)`;
  else summary = equal ? `${k} of ${n} keys` : `at least ${k} of ${n} keys (weights differ)`;
  return {
    kind: 'account',
    address,
    role,
    minKeys: k,
    keys,
    threshold,
    quantumExposed: k > 0 && keys.some((s) => s.type === 'ed25519_public_key' || s.type === 'ed25519_signed_payload'),
    summary,
  };
}

const keyKind = (t: string) =>
  t === 'ed25519_public_key' ? 'Ed25519 key' : t === 'sha256_hash' ? 'hash-preimage signer' : t === 'preauth_tx' ? 'pre-authorised transaction' : 'signed-payload key';

export class Reporter {
  private servers: rpc.Server[];
  private turn = 0;
  constructor(readonly net: ReportNet = MAINNET) {
    this.servers = net.rpc.map((u) => new rpc.Server(u));
  }

  private get server(): rpc.Server {
    return this.servers[this.turn++ % this.servers.length];
  }

  async account(address: string): Promise<HorizonAccount | null> {
    const r = await fetch(`${this.net.horizon}/accounts/${address}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`horizon ${r.status} for ${address}`);
    return (await r.json()) as HorizonAccount;
  }

  async assetStats(code: string, issuer: string): Promise<{ holders?: number; supply?: string }> {
    const r = await fetch(`${this.net.horizon}/assets?asset_code=${code}&asset_issuer=${issuer}`);
    if (!r.ok) return {};
    const rec = (await r.json())._embedded?.records?.[0];
    if (!rec) return {};
    const classic = Number(rec.balances?.authorized ?? 0) + Number(rec.balances?.authorized_to_maintain_liabilities ?? 0);
    return {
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
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim) || !sim.result) return null;
    return sim.result.retval;
  }

  async sacDeployed(contractId: string): Promise<boolean> {
    try {
      await this.server.getContractInstance(contractId);
      return true;
    } catch (e) {
      // Only "not found" means not deployed; network errors must not read as a finding.
      if (String((e as Error)?.message).includes('Could not obtain contract instance')) return false;
      throw e;
    }
  }

  /** Wasm hash a contract runs, resolving CAP-85 external references; notes who can swap the code. */
  async code(id: string): Promise<{ wasmHash?: string; codeOwner?: string }> {
    try {
      const exe = (await this.server.getContractInstance(id)).executable;
      if (exe.type === 'contractExecutableWasm') return { wasmHash: Buffer.from(exe.wasmHash.toBytes()).toString('hex') };
      if (exe.type === 'contractExecutableExternalRef') {
        const h = await this.server.getExternalRefWasmHash(exe.externalRef);
        return { wasmHash: Buffer.from(h).toString('hex'), codeOwner: Address.fromScAddress(exe.externalRef.executableOwner).toString() };
      }
    } catch {
      // Archived or unreadable instance: reported as a custom contract.
    }
    return {};
  }

  /** `sac`: the asset contract this admin is expected to govern. */
  async contractAuthority(id: string, role: string, sac?: string): Promise<Authority> {
    const { wasmHash, codeOwner } = await this.code(id);
    // Code behind a CAP-85 reference can be swapped by its owner, so it is not trusted as Ballast.
    const release = wasmHash && !codeOwner ? BALLAST_WASM[wasmHash] : undefined;
    if (release) {
      const cfg = scValToNative((await this.view(id, 'config'))!);
      // A governor configured for another asset cannot call this SAC's admin functions.
      if (sac && cfg.asset !== sac) {
        return { kind: 'contract', address: id, role, minKeys: 1, keys: [], quantumExposed: false, wasmHash, summary: 'Ballast Governor configured for a different asset: review it' };
      }
      const signers = cfg.signers as { ed25519_pk?: Buffer }[];
      const hybrid = signers.filter((s) => s.ed25519_pk).length;
      const p = cfg.policy;
      return {
        kind: 'contract',
        address: id,
        role,
        minKeys: cfg.threshold,
        keys: [],
        quantumExposed: false,
        wasmHash,
        summary: `Ballast Governor: ${cfg.threshold} of ${signers.length} ML-DSA-65 signers${hybrid ? ` (${hybrid} hybrid)` : ''}`,
        governor: {
          release,
          threshold: cfg.threshold,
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
    return {
      kind: 'contract',
      address: id,
      role,
      minKeys: 1,
      keys: [],
      quantumExposed: false,
      wasmHash,
      summary: codeOwner
        ? `custom contract whose code ${short(codeOwner)} can replace (CAP-85 reference)`
        : 'custom contract: its code decides; review it',
    };
  }

  async report(code: string, issuer: string): Promise<Report> {
    const asset = code === 'XLM' ? Asset.native() : new Asset(code, issuer);
    const contract = asset.contractId(this.net.passphrase);
    const [acct, stats, deployed, latest] = await Promise.all([
      this.account(issuer),
      this.assetStats(code, issuer),
      this.sacDeployed(contract),
      this.server.getLatestLedger().catch(() => undefined),
    ]);
    const issuerMed = accountAuthority(issuer, acct, 'med', 'issuer account');

    let admin: Authority | undefined;
    let adminIsIssuer: boolean | undefined;
    if (deployed) {
      const v = await this.view(contract, 'admin');
      if (!v) throw new Error(`could not read the SAC admin of ${contract}`);
      const adminAddr = Address.fromScVal(v).toString();
      if (adminAddr) {
        adminIsIssuer = adminAddr === issuer;
        if (adminIsIssuer) admin = { ...issuerMed, role: 'SAC admin (the issuer)' };
        else if (adminAddr.startsWith('G')) admin = accountAuthority(adminAddr, await this.account(adminAddr), 'med', 'SAC admin account');
        else admin = await this.contractAuthority(adminAddr, 'SAC admin contract', contract);
      }
    }

    const { flags, powers, level, headline, quantumExposed, issuerHigh } = assess(issuer, acct, admin, adminIsIssuer);

    const ex = this.net.explorer;
    return {
      asset: { code, issuer, contract },
      network: this.net.name,
      at: new Date().toISOString(),
      ledger: latest?.sequence,
      homeDomain: acct?.home_domain,
      holders: stats.holders,
      supply: stats.supply,
      flags,
      issuer: issuerMed,
      issuerHigh,
      sac: { deployed, admin, adminIsIssuer },
      powers,
      level,
      headline,
      quantumExposed,
      evidence: [
        { label: 'Issuer account (Horizon JSON)', url: `${this.net.horizon}/accounts/${issuer}` },
        { label: 'Issuer on StellarExpert', url: `${ex}/account/${issuer}` },
        { label: 'Asset statistics (Horizon JSON)', url: `${this.net.horizon}/assets?asset_code=${code}&asset_issuer=${issuer}` },
        ...(deployed ? [{ label: 'Stellar Asset Contract', url: `${ex}/contract/${contract}` }] : []),
        ...(admin && !adminIsIssuer ? [{ label: 'SAC admin', url: `${ex}/${admin.kind === 'contract' ? 'contract' : 'account'}/${admin.address}` }] : []),
      ],
    };
  }
}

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
  const issuerMed = accountAuthority(issuer, acct, 'med', 'issuer account');
  const issuerLow = accountAuthority(issuer, acct, 'low', 'issuer account');
  const issuerHigh = accountAuthority(issuer, acct, 'high', 'issuer account');
  const can = (a?: Authority) => !!a && a.minKeys > 0;
  const uniq = (list: (Authority | undefined)[]) => list.filter((a): a is Authority => can(a));
  // A SAC admin that is the issuer adds no new path beyond the issuer itself.
  const adminPath = admin && !adminIsIssuer ? admin : undefined;

  const mintHolders = uniq([issuerMed, adminPath]);
  // Without AUTH_IMMUTABLE the issuer can set AUTH_REVOCABLE (medium) and then freeze (low).
  const issuerFreeze = flags.authRevocable ? issuerLow : !flags.authImmutable ? (issuerMed.minKeys >= issuerLow.minKeys ? issuerMed : issuerLow) : undefined;
  const freezeHolders = uniq([issuerFreeze, flags.authRevocable ? adminPath : undefined]);
  const clawHolders = flags.clawbackEnabled ? uniq([issuerMed, adminPath]) : [];
  // Flags, home domain and a SAC set_admin by the issuer need medium; signers and thresholds need high.
  const issuerRules = can(issuerMed) && (!can(issuerHigh) || issuerMed.minKeys <= issuerHigh.minKeys) ? issuerMed : issuerHigh;
  const rulesHolders = uniq([issuerRules, adminPath]);

  const powers: Power[] = [
    {
      id: 'mint',
      label: 'Create new supply',
      enabled: mintHolders.length > 0,
      note: !mintHolders.length
        ? 'nobody can issue more: supply is fixed'
        : can(issuerMed)
          ? 'a payment from the issuer creates supply' + (adminPath ? '; the SAC admin can also call mint()' : '')
          : 'the issuer key is locked; only the SAC admin can call mint()',
      holders: mintHolders,
    },
    {
      id: 'freeze',
      label: 'Freeze a holder',
      enabled: freezeHolders.length > 0,
      note: flags.authRevocable
        ? 'AUTH_REVOCABLE is set'
        : flags.authImmutable
          ? 'AUTH_REVOCABLE is off and flags are immutable: holders cannot be frozen'
          : 'AUTH_REVOCABLE is off, but the issuer can turn it on (medium threshold) and then freeze',
      holders: freezeHolders,
    },
    {
      id: 'clawback',
      label: 'Claw back balances',
      enabled: clawHolders.length > 0,
      note: flags.clawbackEnabled
        ? 'AUTH_CLAWBACK_ENABLED is set (for trustlines opened after it)'
        : flags.authImmutable
          ? 'clawback is off and flags are immutable; trustlines opened while it was on (if ever) keep it'
          : 'clawback is off; the issuer could turn it on for trustlines opened later. Trustlines opened while it was on (if ever) keep it',
      holders: clawHolders,
    },
    {
      id: 'rules',
      label: 'Change keys, flags or admin',
      enabled: rulesHolders.length > 0,
      note: (flags.authImmutable ? 'flags are immutable; ' : 'flags and SAC set_admin at the issuer medium threshold; ') + 'signers and thresholds at the high threshold',
      holders: rulesHolders,
    },
  ];

  const active = powers.filter((p) => p.enabled).flatMap((p) => p.holders);
  const quantumExposed = active.some((a) => a.quantumExposed);
  const anyMint = mintHolders.length > 0;
  let level: Level;
  let headline: string;
  if (!acct && !admin) {
    level = 'no-issuer';
    headline = 'Issuer account was merged; whoever holds its key can recreate it and issue again';
  } else if (!active.length) {
    level = 'fixed';
    headline = 'Locked: no key or contract can mint, freeze, claw back or change the rules';
  } else if (active.every((a) => a.governor)) {
    level = 'pq-governed';
    headline = `Post-quantum governed: ${active[0].summary}`;
  } else if (active.some((a) => a.kind === 'contract' && !a.governor) && !quantumExposed) {
    level = 'custom-contract';
    headline = 'Controlled by a custom contract; review its code';
  } else if (active.some((a) => a.kind === 'account' && a.minKeys === 1)) {
    level = 'single-key';
    const who = active.find((a) => a.kind === 'account' && a.minKeys === 1)!;
    headline = `${anyMint ? 'Supply' : 'Holder controls'} can be changed by ${who.summary} (${short(who.address)})`;
  } else {
    level = 'multisig';
    const a = active.find((x) => x.kind === 'account')!;
    headline = `Classical multisig: ${a.summary}`;
  }

  return { flags, powers, level, headline, quantumExposed, issuerHigh };
}
