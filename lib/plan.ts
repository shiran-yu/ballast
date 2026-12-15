// Migration plan for a real asset: the ordered steps that put its powers behind a Ballast
// Governor, and who has to sign each one, derived from its Issuer Control Report.
import type { Authority, Report } from './report.ts';
import { short } from './governor.ts';

export interface PlanStep {
  title: string;
  /** Who must authorise it, in plain words. */
  signer: string;
  /** 'ready' when the current configuration allows it; 'blocked' with a reason otherwise. */
  state: 'ready' | 'done' | 'blocked' | 'note';
  detail: string;
}

const signWith = (a: Authority) =>
  a.kind === 'missing'
    ? `the original key of ${short(a.address)}, once the account is recreated`
    : a.kind === 'account'
      ? a.minKeys === 0
        ? 'nobody (locked)'
        : `${a.summary} of ${short(a.address)} (threshold ${a.threshold})`
      : `the contract ${short(a.address)}`;

export function migrationPlan(r: Report): PlanStep[] {
  const steps: PlanStep[] = [];
  if (r.level === 'pq-governed') {
    return [{ title: 'Already governed by a Ballast Governor', signer: '-', state: 'done', detail: r.headline }];
  }
  if (r.level === 'fixed') {
    return [{ title: 'Nothing to migrate', signer: '-', state: 'done', detail: 'No key or contract holds any power over this asset.' }];
  }
  const merged = r.issuer.kind === 'missing';
  // Locked only when no threshold of the issuer can be reached (high can rewrite the others).
  const locked = !merged && r.issuer.minKeys === 0 && r.issuerLow.minKeys === 0 && r.issuerHigh.minKeys === 0;
  const governed = !!r.sac.admin?.governor && !r.sac.adminIsIssuer;

  if (!r.flags.clawbackEnabled || !r.flags.authRevocable) {
    steps.push({
      title: 'Decide on freeze and clawback flags first',
      signer: signWith(r.issuer),
      state: r.flags.authImmutable ? 'blocked' : 'note',
      detail: r.flags.authImmutable
        ? 'AUTH_IMMUTABLE is set, so flags cannot change; the governor can only exercise the powers the asset already has.'
        : 'Flags cannot be changed after the issuer is locked. AUTH_CLAWBACK_ENABLED only applies to trustlines opened after it is set.',
    });
  }

  steps.push({
    title: 'Deploy the Stellar Asset Contract',
    signer: 'anyone (fee payer only)',
    state: r.sac.deployed ? 'done' : 'ready',
    detail: r.sac.deployed ? `Deployed at ${r.asset.contract}.` : 'Its admin starts as the issuer account.',
  });

  steps.push({
    title: 'Deploy a Ballast Governor with the signers’ ML-DSA-65 public keys',
    signer: 'anyone (fee payer only)',
    state: governed ? 'done' : 'ready',
    detail: governed
      ? `Already the SAC admin: ${r.sac.admin!.summary}.`
      : 'Each signer generates a seed offline and shares only the public key. Choose the threshold, mint limit, supply cap and timelock. Audit first.',
  });

  const admin = r.sac.admin ?? r.issuer;
  const adminWho = r.sac.adminIsIssuer || !r.sac.deployed ? r.issuer : admin;
  steps.push({
    title: 'Hand the SAC admin to the governor (set_admin)',
    signer: governed ? '-' : signWith(adminWho),
    state: governed ? 'done' : adminWho.kind === 'contract' ? 'note' : adminWho.kind === 'missing' || adminWho.minKeys === 0 ? 'blocked' : 'ready',
    detail: governed
      ? 'A Ballast Governor already administers the SAC.'
      : adminWho.kind === 'contract'
        ? 'The current admin is a contract: its own governance must call set_admin.'
        : adminWho.kind === 'missing'
          ? 'The admin account was merged: it must be recreated (CreateAccount) before its key can sign set_admin.'
          : adminWho.minKeys === 0
            ? 'The current admin cannot sign anything, so the admin can never move.'
            : 'Authorised at the admin account’s medium threshold.',
  });

  steps.push({
    title: 'Check governor.is_admin() returns true',
    signer: 'anyone (read-only)',
    state: 'ready',
    detail: 'Never lock the issuer before this check passes.',
  });

  const others = r.issuer.keys.filter((k) => k.key !== r.asset.issuer);
  steps.push({
    title: 'Lock the issuer account',
    signer: signWith(r.issuerHigh),
    state: merged || (!locked && r.issuerHigh.minKeys === 0) ? 'blocked' : locked ? 'done' : 'ready',
    detail: merged
      ? 'The issuer account was merged, so there is nothing to lock yet; but anyone can recreate it with CreateAccount, and its original Ed25519 key then has master weight 1 and thresholds 0. The key holder must recreate it and set master weight 0.'
      : locked
        ? 'Already locked.'
        : r.issuerHigh.minKeys === 0
          ? 'The high threshold cannot be reached, so the signers can never be removed; the issuer keeps its lower-threshold powers.'
          : `One transaction at the high threshold: master weight 0${others.length ? ` and remove ${others.length} other signer${others.length > 1 ? 's' : ''}` : ''}. Irreversible.`,
  });
  return steps;
}
