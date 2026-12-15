// Migration plan for a real asset: the ordered steps that put its powers behind a Ballast
// Governor, and who has to sign each one, derived from its Issuer Control Report.
import { Account, AuthClawbackEnabledFlag, type AuthFlag, AuthRevocableFlag, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { type Authority, BALLAST_WASM, MAINNET, type Report, Reporter, TESTNET_REPORT, minSigners } from './report.ts';
import { short } from './governor.ts';
import { signerToRemove } from './deploy.ts';

export type StepId = 'nothing' | 'flags' | 'sac' | 'governor' | 'set_admin' | 'check' | 'lock';

export interface PlanStep {
  id: StepId;
  title: string;
  /** Who must authorise it, in plain words. */
  signer: string;
  /** 'ready' when the current configuration allows it; 'blocked' with a reason otherwise. */
  state: 'ready' | 'done' | 'blocked' | 'note';
  detail: string;
  /** What "Prepare" gives: an unsigned classic envelope, or stellar CLI lines for a Soroban step (they need simulation). */
  prepare?: 'xdr' | 'cli';
}

/** Fewest keys that can sign a new transaction: a pre-authorised tx applies only its own, pre-set one. */
const keysOnly = (a: Authority) => (a.kind === 'account' ? minSigners(a.keys.filter((k) => k.type !== 'preauth_tx'), a.threshold ?? 0) : a.minKeys);

const PRE_ONLY = 'Only a pre-authorised transaction (content unknown) reaches this threshold, and it cannot sign a new transaction.';

const signWith = (a: Authority) =>
  a.kind === 'missing'
    ? `the original key of ${short(a.address)}, once the account is recreated`
    : a.kind === 'account'
      ? a.minKeys === 0
        ? 'nobody (locked)'
        : keysOnly(a) === 0
          ? 'only a pre-authorised transaction (content unknown)'
          : `${a.summary} of ${short(a.address)} (threshold ${a.threshold})`
      : `the contract ${short(a.address)}`;

/** Who calls set_admin: the issuer while it is the admin (or before the SAC exists), otherwise the current admin. */
const adminOf = (r: Report) => (r.sac.adminIsIssuer || !r.sac.deployed ? r.issuer : (r.sac.admin ?? r.issuer));

export function migrationPlan(r: Report): PlanStep[] {
  const steps: PlanStep[] = [];
  if (r.level === 'pq-governed') {
    return [{ id: 'nothing', title: 'Already governed by a Ballast Governor', signer: '-', state: 'done', detail: r.headline }];
  }
  if (r.level === 'fixed') {
    return [{ id: 'nothing', title: 'Nothing to migrate', signer: '-', state: 'done', detail: 'No key or contract holds any power over this asset.' }];
  }
  const merged = r.issuer.kind === 'missing';
  // Locked only when no threshold of the issuer can be reached (high can rewrite the others).
  const locked = !merged && r.issuer.minKeys === 0 && r.issuerLow.minKeys === 0 && r.issuerHigh.minKeys === 0;
  const governed = !!r.sac.admin?.governor && !r.sac.adminIsIssuer;

  if (!r.flags.clawbackEnabled || !r.flags.authRevocable) {
    const state = locked ? 'done' : r.flags.authImmutable || (!merged && keysOnly(r.issuer) === 0) ? 'blocked' : 'note';
    steps.push({
      id: 'flags',
      title: 'Decide on freeze and clawback flags first',
      signer: locked ? '-' : signWith(r.issuer),
      state,
      detail: locked
        ? 'The issuer is locked, so its flags are final; the governor can only exercise the powers the asset already has.'
        : r.flags.authImmutable
          ? 'AUTH_IMMUTABLE is set, so flags cannot change; the governor can only exercise the powers the asset already has.'
          : state === 'blocked'
            ? PRE_ONLY
            : 'Flags cannot be changed after the issuer is locked. AUTH_CLAWBACK_ENABLED only applies to trustlines opened after it is set. Prepare sets every flag that is off; skip it to keep them off.',
      ...(state === 'note' && !merged ? { prepare: 'xdr' as const } : {}),
    });
  }

  steps.push({
    id: 'sac',
    title: 'Deploy the Stellar Asset Contract',
    signer: 'anyone (fee payer only)',
    state: r.sac.deployed ? 'done' : 'ready',
    detail: r.sac.deployed ? `Deployed at ${r.asset.contract}.` : 'Its admin starts as the issuer account.',
    ...(r.sac.deployed ? {} : { prepare: 'cli' as const }),
  });

  steps.push({
    id: 'governor',
    title: 'Deploy a Ballast Governor with the signers’ ML-DSA-65 public keys',
    signer: 'anyone (fee payer only)',
    state: governed ? 'done' : 'ready',
    detail: governed
      ? `Already the SAC admin: ${r.sac.admin!.summary}.`
      : 'Each signer generates a seed offline and shares only the public key. Choose the operational and control thresholds (the template uses 4 signers, 2 for operations and 3 for control, so one lost key blocks nothing), mint limit, supply cap and timelock. Audit first.',
    ...(governed ? {} : { prepare: 'cli' as const }),
  });

  const adminWho = adminOf(r);
  const adminState = governed
    ? 'done'
    : adminWho.kind === 'contract'
      ? 'note'
      : adminWho.kind === 'missing' || adminWho.minKeys === 0 || keysOnly(adminWho) === 0
        ? 'blocked'
        : 'ready';
  steps.push({
    id: 'set_admin',
    title: 'Hand the SAC admin to the governor (set_admin)',
    signer: governed ? '-' : signWith(adminWho),
    state: adminState,
    detail: governed
      ? 'A Ballast Governor already administers the SAC.'
      : adminWho.kind === 'contract'
        ? 'The current admin is a contract: its own governance must call set_admin.'
        : adminWho.kind === 'missing'
          ? 'The admin account was merged: it must be recreated (CreateAccount) before its key can sign set_admin.'
          : adminWho.minKeys === 0
            ? 'The current admin cannot sign anything, so the admin can never move.'
            : keysOnly(adminWho) === 0
              ? PRE_ONLY
              : 'Authorised at the admin account’s medium threshold.',
    ...(adminState === 'ready' ? { prepare: 'cli' as const } : {}),
  });

  steps.push({
    id: 'check',
    title: 'Check governor.is_admin() returns true',
    signer: 'anyone (read-only)',
    state: 'ready',
    detail: 'Never lock the issuer before this check passes.',
    prepare: 'cli',
  });

  const others = r.issuer.keys.filter((k) => k.key !== r.asset.issuer);
  const unreachable = !locked && keysOnly(r.issuerHigh) === 0;
  const lockState = merged || unreachable ? 'blocked' : locked ? 'done' : 'ready';
  steps.push({
    id: 'lock',
    title: 'Lock the issuer account',
    signer: signWith(r.issuerHigh),
    state: lockState,
    detail: merged
      ? 'The issuer account was merged, so there is nothing to lock yet; but anyone can recreate it with CreateAccount, and its original Ed25519 key then has master weight 1 and thresholds 0. The key holder must recreate it and set master weight 0.'
      : locked
        ? 'Already locked.'
        : r.issuerHigh.minKeys === 0
          ? 'The high threshold cannot be reached, so the signers can never be removed; the issuer keeps its lower-threshold powers.'
          : unreachable
            ? `${PRE_ONLY} So the signers cannot be removed by a new transaction.`
            : `One transaction at the high threshold: master weight 0${others.length ? ` and remove ${others.length} other signer${others.length > 1 ? 's' : ''}` : ''}. Irreversible. Afterwards the issuer can no longer change its home_domain or any other account option, so its SEP-1 stellar.toml stays on ${r.homeDomain ? `the current domain (${r.homeDomain})` : 'no domain (none is set)'}.`,
    ...(lockState === 'ready' ? { prepare: 'xdr' as const } : {}),
  });
  return steps;
}

/** The report's network settings. */
export const netOf = (r: Report) => (r.network === 'testnet' ? TESTNET_REPORT : MAINNET);

/** Inclusion fee per operation in stroops (10x the minimum); the envelope stays valid for one hour. */
const FEE = '1000';
const VALID_SECS = 3600;

/**
 * Unsigned envelope for a classic step, from the issuer at `sequence` (its current sequence number).
 * flags: SetOptions setting every flag that is off. lock: remove every other signer, then master weight 0.
 */
export function classicXdr(r: Report, id: 'flags' | 'lock', sequence: string, now = Date.now()): string {
  const setFlags = (r.flags.authRevocable ? 0 : AuthRevocableFlag) | (r.flags.clawbackEnabled ? 0 : AuthClawbackEnabledFlag);
  const ops =
    id === 'flags'
      ? [Operation.setOptions({ setFlags: setFlags as AuthFlag })]
      : [
          ...r.issuer.keys.filter((k) => k.key !== r.asset.issuer).map((k) => Operation.setOptions({ signer: { ...signerToRemove(k.key), weight: 0 } })),
          Operation.setOptions({ masterWeight: 0, lowThreshold: 1, medThreshold: 1, highThreshold: 1 }),
        ];
  const b = new TransactionBuilder(new Account(r.asset.issuer, sequence), { fee: FEE, networkPassphrase: netOf(r).passphrase }).setTimebounds(
    0,
    Math.floor(now / 1000) + VALID_SECS,
  );
  ops.forEach((o) => b.addOperation(o));
  return b.build().toEnvelope().toXDR('base64');
}

/** Stellar Lab deep link that imports an envelope for signing (the route stellar-cli's --sign-with-lab opens). */
export const labLink = (xdr: string, passphrase: string) =>
  `https://lab.stellar.org/transaction/cli-sign?xdr=${encodeURIComponent(xdr)}&networkPassphrase=${encodeURIComponent(passphrase)}`;

/** stellar CLI (v30) lines for a Soroban step; <ANGLE> placeholders are for the operator to fill. */
export function cliCommands(r: Report, id: StepId): string[] {
  const n = netOf(r);
  const net = `--rpc-url ${n.rpc[0]} --network-passphrase "${n.passphrase}"`;
  switch (id) {
    case 'sac':
      return [`stellar contract asset deploy --asset ${r.asset.code}:${r.asset.issuer} --source-account <FEE_PAYER> --sign-with-lab ${net}`];
    case 'governor':
      return [
        '# Upload the audited governor Wasm once per network; its sha256 must equal the hash below.',
        `stellar contract upload --wasm ballast_governor.wasm --source-account <FEE_PAYER> --sign-with-lab ${net}`,
        `stellar contract deploy --wasm-hash ${Object.keys(BALLAST_WASM)[0]} --source-account <FEE_PAYER> --sign-with-lab ${net} -- --asset ${r.asset.contract} --signers '[{"ml_dsa_pk":"<SIGNER_0_ML_DSA_65_PK_HEX>","ed25519_pk":null},{"ml_dsa_pk":"<SIGNER_1_ML_DSA_65_PK_HEX>","ed25519_pk":null},{"ml_dsa_pk":"<SIGNER_2_ML_DSA_65_PK_HEX>","ed25519_pk":null},{"ml_dsa_pk":"<SIGNER_3_ML_DSA_65_PK_HEX>","ed25519_pk":null}]' --operational_threshold 2 --control_threshold 3 --policy '{"mint_window_secs":86400,"mint_window_limit":"<STROOPS>","supply_cap":"<STROOPS>","timelock_secs":172800,"proposal_ttl_secs":86400}'`,
      ];
    case 'set_admin':
      return [`stellar contract invoke --id ${r.asset.contract} --source-account ${adminOf(r).address} --sign-with-lab ${net} -- set_admin --new_admin <GOVERNOR_ID>`];
    case 'check':
      return [`stellar contract invoke --id <GOVERNOR_ID> --source-account <ANY_ACCOUNT> --send=no ${net} -- is_admin`];
    default:
      return [];
  }
}

export type Prepared = { kind: 'xdr'; xdr: string; lab: string; sequence: string } | { kind: 'cli'; lines: string[] };

/** Read-only: fetches the issuer's sequence (and live signers and flags) from Horizon at click time. Never signs or sends. */
export async function prepare(r: Report, step: PlanStep): Promise<Prepared> {
  if (step.prepare !== 'xdr' || (step.id !== 'flags' && step.id !== 'lock')) return { kind: 'cli', lines: cliCommands(r, step.id) };
  const acct = await new Reporter(netOf(r)).account(r.asset.issuer);
  if (!acct?.sequence) throw new Error('the issuer account is not on the ledger');
  // Build from the live account, not the report: signers or flags may have changed since it was read.
  const live: Report = {
    ...r,
    flags: { ...r.flags, authRevocable: acct.flags.auth_revocable, clawbackEnabled: acct.flags.auth_clawback_enabled },
    issuer: { ...r.issuer, keys: acct.signers.filter((s) => s.weight > 0) },
  };
  const xdr = classicXdr(live, step.id, acct.sequence);
  return { kind: 'xdr', xdr, lab: labLink(xdr, netOf(r).passphrase), sequence: acct.sequence };
}
