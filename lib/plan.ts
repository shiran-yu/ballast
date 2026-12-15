// Migration plan for a real asset: the ordered steps that put its powers behind a Ballast
// Governor, and who has to sign each one, derived from its Issuer Control Report.
import type { Authority, Report } from './report.ts';

export interface PlanStep {
  title: string;
  /** Who must authorise it, in plain words. */
  signer: string;
  /** 'ready' when the current configuration allows it; 'blocked' with a reason otherwise. */
  state: 'ready' | 'done' | 'blocked' | 'note';
  detail: string;
}

const signWith = (a: Authority) =>
  a.kind === 'account'
    ? a.minKeys === 0
      ? 'nobody (locked)'
      : `${a.summary} of ${a.address.slice(0, 4)}…${a.address.slice(-4)} (threshold ${a.threshold})`
    : `the contract ${a.address.slice(0, 4)}…${a.address.slice(-4)}`;

const high0 = (r: Report) =>
  r.powers.find((p) => p.id === 'rules')?.holders.find((h) => h.address === r.asset.issuer && h.kind === 'account') ?? r.issuer;

export function migrationPlan(r: Report): PlanStep[] {
  const steps: PlanStep[] = [];
  if (r.level === 'pq-governed') {
    return [{ title: 'Already governed by a Ballast Governor', signer: '-', state: 'done', detail: r.headline }];
  }
  if (r.level === 'fixed' || r.level === 'no-issuer') {
    return [{ title: 'Nothing to migrate', signer: '-', state: 'done', detail: 'No key or contract holds any power over this asset.' }];
  }

  if (!r.flags.clawbackEnabled || !r.flags.authRevocable) {
    steps.push({
      title: 'Decide on freeze and clawback flags first',
      signer: signWith(high0(r)),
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
    state: 'ready',
    detail: 'Each signer generates a seed offline and shares only the public key. Choose the threshold, mint limit, supply cap and timelock. Audit first.',
  });

  const admin = r.sac.admin ?? r.issuer;
  const adminWho = r.sac.adminIsIssuer || !r.sac.deployed ? r.issuer : admin;
  steps.push({
    title: 'Hand the SAC admin to the governor (set_admin)',
    signer: signWith(adminWho),
    state: adminWho.kind === 'contract' ? 'note' : adminWho.minKeys === 0 ? 'blocked' : 'ready',
    detail:
      adminWho.kind === 'contract'
        ? 'The current admin is a contract: its own governance must call set_admin.'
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
  // Changing flags or signers needs the issuer's high threshold, which the 'rules' power records.
  const high = high0(r);
  steps.push({
    title: 'Lock the issuer account',
    signer: signWith(high),
    state: r.issuer.kind === 'missing' ? 'done' : r.issuer.minKeys === 0 ? 'done' : 'ready',
    detail:
      r.issuer.minKeys === 0
        ? 'Already locked.'
        : `One setOptions at the high threshold: master weight 0${others.length ? ` and remove ${others.length} other signer${others.length > 1 ? 's' : ''}` : ''}. Irreversible.`,
  });
  return steps;
}
