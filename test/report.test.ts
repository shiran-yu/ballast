import { afterEach, describe, expect, it, vi } from 'vitest';
import { Address, Asset, contract, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { type Authority, type ClassicSigner, type HorizonAccount, MAINNET, Reporter, accountAuthority, assess, effective, minSigners, soloEd25519 } from '../lib/report.ts';
import { BALLAST_WASM } from '../lib/report.ts';
import { assetKey, toApiAsset } from '../lib/api.ts';

const ISSUER = 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
const flags = (o: Partial<HorizonAccount['flags']> = {}) => ({
  auth_required: false,
  auth_revocable: false,
  auth_immutable: false,
  auth_clawback_enabled: false,
  ...o,
});
const ed = (key: string, weight: number): ClassicSigner => ({ key, weight, type: 'ed25519_public_key' });
const hash = (key: string, weight: number): ClassicSigner => ({ key, weight, type: 'sha256_hash' });
const preauth = (key: string, weight: number): ClassicSigner => ({ key, weight, type: 'preauth_tx' });
const acct = (signers: ClassicSigner[], t: [number, number, number], f = flags()): HorizonAccount => ({
  signers,
  thresholds: { low_threshold: t[0], med_threshold: t[1], high_threshold: t[2] },
  flags: f,
});
const governor: Authority = {
  kind: 'contract',
  address: 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L',
  role: 'SAC admin contract',
  minKeys: 2,
  keys: [],
  quantumExposed: false,
  summary: 'Ballast Governor: 2 of 3 ML-DSA-65 signers',
  governor: { release: 'ballast-governor 0.2.0', threshold: 2, signers: 3, hybrid: 0, policy: {} },
};

describe('minSigners', () => {
  it('needs weight >= 1 even at threshold 0', () => {
    expect(minSigners([{ weight: 1 }], 0)).toBe(1);
    expect(minSigners([{ weight: 0 }], 0)).toBe(0);
  });
  it('takes the heaviest keys first', () => {
    expect(minSigners([{ weight: 1 }, { weight: 5 }, { weight: 2 }], 6)).toBe(2);
  });
  it('returns 0 when the threshold is out of reach', () => {
    expect(minSigners([{ weight: 1 }, { weight: 1 }], 3)).toBe(0);
  });
});

describe('accountAuthority', () => {
  it('describes a lone master key', () => {
    const a = accountAuthority(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0]), 'med', 'issuer account');
    expect(a.minKeys).toBe(1);
    expect(a.summary).toBe('one Ed25519 key');
    expect(a.quantumExposed).toBe(true);
  });
  it('treats master weight 0 as locked', () => {
    const a = accountAuthority(ISSUER, acct([ed(ISSUER, 0)], [1, 1, 1]), 'med', 'issuer account');
    expect(a.minKeys).toBe(0);
    expect(a.quantumExposed).toBe(false);
  });
  it('counts only the keys that can act alone', () => {
    // TFT-like: threshold 5, weights 7,5,5 and eight keys of weight 1
    const signers = [ed('A', 7), ed('B', 5), ed('C', 5), ...'DEFGHIJK'.split('').map((k) => ed(k, 1))];
    expect(accountAuthority(ISSUER, acct(signers, [5, 5, 5]), 'med', 'x').summary).toBe('any one of 3 keys (11 signers in total)');
    expect(accountAuthority(ISSUER, acct([ed('A', 2), ed('B', 1)], [2, 2, 2]), 'med', 'x').summary).toBe('one Ed25519 key alone (2 signers in total)');
  });
  it('says "at least" when weights differ', () => {
    const signers = [ed('A', 10), ed('B', 10), ed('C', 10), ed('D', 1), ed('E', 1), ed('F', 1)];
    expect(accountAuthority(ISSUER, acct(signers, [20, 20, 20]), 'med', 'x').summary).toBe('at least 2 of 6 keys (weights differ)');
  });
  it('counts k of n', () => {
    const a = accountAuthority(ISSUER, acct([ed('A', 1), ed('B', 1), ed('C', 1), ed('D', 1)], [2, 2, 2]), 'med', 'issuer account');
    expect(a.summary).toBe('2 of 4 keys');
  });
  it('is quantum-exposed only when Ed25519 keys alone reach the threshold', () => {
    const mixed = acct([ed('A', 1), hash('H', 1)], [2, 2, 2]);
    expect(accountAuthority(ISSUER, mixed, 'med', 'x').minKeys).toBe(2);
    expect(accountAuthority(ISSUER, mixed, 'med', 'x').quantumExposed).toBe(false);
    expect(accountAuthority(ISSUER, acct([ed('A', 1), hash('H', 1)], [1, 1, 1]), 'med', 'x').quantumExposed).toBe(true);
    expect(accountAuthority(ISSUER, acct([hash('H', 1)], [1, 1, 1]), 'med', 'x').quantumExposed).toBe(false);
  });
  it('counts a pre-authorised transaction as able to act, but not as an Ed25519 key', () => {
    // Its content is unknown (only the hash is on chain), so it may do anything its weight allows.
    const a = accountAuthority(ISSUER, acct([ed('A', 1), preauth('P', 5)], [2, 2, 2]), 'med', 'x');
    expect(a.minKeys).toBe(1);
    expect(a.quantumExposed).toBe(false);
    expect(a.summary).toBe('a pre-authorised transaction (content unknown)');
    const b = accountAuthority(ISSUER, acct([ed('A', 2), preauth('P', 1)], [2, 2, 2]), 'med', 'x');
    expect(b.minKeys).toBe(1);
    expect(b.summary).toBe('one Ed25519 key (+1 pre-authorised tx)');
    const c = accountAuthority(ISSUER, acct([ed('A', 1), ed('B', 1), preauth('P', 2)], [2, 2, 2]), 'med', 'x');
    expect(c.summary).toBe('a pre-authorised transaction (content unknown), or 2 of 2 keys');
    const d = accountAuthority(ISSUER, acct([ed('A', 1), preauth('P', 1)], [2, 2, 2]), 'med', 'x');
    expect(d.minKeys).toBe(2);
    expect(d.summary).toBe('2 signers including a pre-authorised transaction (content unknown)');
    expect(d.quantumExposed).toBe(false);
  });
  it('labels hash-preimage signers and never calls them keys of a classical set', () => {
    const a = accountAuthority(ISSUER, acct([ed('A', 1), hash('H', 1)], [2, 2, 2]), 'med', 'x');
    expect(a.summary).toBe('2 of 2 signers (1 hash-preimage signer)');
    expect(accountAuthority(ISSUER, acct([hash('H', 1)], [1, 1, 1]), 'med', 'x').summary).toBe('one hash-preimage signer');
  });
  it('treats a merged account as recreatable by its own key', () => {
    const a = accountAuthority(ISSUER, null, 'med', 'issuer account');
    expect(a.kind).toBe('missing');
    expect(a.minKeys).toBe(1);
    expect(a.quantumExposed).toBe(true);
  });
});

describe('effective', () => {
  it('uses the high threshold when it needs fewer keys than medium', () => {
    // Medium unreachable, high reachable: high can lower the medium threshold.
    const a = effective(ISSUER, acct([ed(ISSUER, 1)], [0, 10, 1]), 'med', 'issuer account');
    expect(a.minKeys).toBe(1);
    expect(a.summary).toMatch(/via the high threshold/);
  });
  it('keeps medium when it is cheaper', () => {
    const a = effective(ISSUER, acct([ed('A', 1), ed('B', 1), ed('C', 1)], [1, 1, 3]), 'med', 'x');
    expect(a.minKeys).toBe(1);
    expect(a.summary).not.toMatch(/high/);
  });
  it('stays locked when no threshold is reachable', () => {
    expect(effective(ISSUER, acct([ed(ISSUER, 1)], [10, 10, 10]), 'low', 'x').minKeys).toBe(0);
  });
});

describe('assess', () => {
  it('flags a single-key issuer', () => {
    const r = assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0], flags({ auth_revocable: true })), undefined, undefined);
    expect(r.level).toBe('single-key');
    expect(r.powers.find((p) => p.id === 'freeze')!.enabled).toBe(true);
    expect(r.powers.find((p) => p.id === 'clawback')!.enabled).toBe(false);
    expect(r.quantumExposed).toBe(true);
  });

  it('calls a locked issuer without a contract admin fixed', () => {
    const r = assess(ISSUER, acct([ed(ISSUER, 0)], [1, 1, 1]), undefined, undefined);
    expect(r.level).toBe('fixed');
    expect(r.powers.every((p) => !p.enabled)).toBe(true);
  });

  it('recognises a locked issuer governed by Ballast', () => {
    const r = assess(ISSUER, acct([ed(ISSUER, 0)], [1, 1, 1], flags({ auth_revocable: true, auth_clawback_enabled: true })), governor, false);
    expect(r.level).toBe('pq-governed');
    expect(r.quantumExposed).toBe(false);
    expect(r.powers.every((p) => p.enabled && p.holders.length === 1 && p.holders[0].governor)).toBe(true);
    expect(r.powers[0].note).toMatch(/issuer key is locked/);
  });

  it('does not call it governed while the issuer key still works', () => {
    const r = assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0]), governor, false);
    expect(r.level).toBe('single-key');
    expect(r.powers[0].holders).toHaveLength(2);
  });

  it('counts a freeze the issuer can enable', () => {
    const open = assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0]), undefined, undefined);
    expect(open.powers.find((p) => p.id === 'freeze')!.enabled).toBe(true);
    expect(open.powers.find((p) => p.id === 'freeze')!.note).toMatch(/can turn it on/);
    const fixed = assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0], flags({ auth_immutable: true })), undefined, undefined);
    expect(fixed.powers.find((p) => p.id === 'freeze')!.enabled).toBe(false);
  });

  it('reports a missing issuer', () => {
    expect(assess(ISSUER, null, undefined, undefined).level).toBe('no-issuer');
  });

  it('flags a merged issuer even when a governor administers the SAC', () => {
    const r = assess(ISSUER, null, governor, false);
    expect(r.level).toBe('no-issuer');
    expect(r.quantumExposed).toBe(true);
    expect(r.headline).toMatch(/not on the ledger.*anyone can create it/);
    expect(power(r, 'mint').holders.some((h) => h.kind === 'missing')).toBe(true);
    // SAC deployed with the merged issuer as admin.
    const own = assess(ISSUER, null, accountAuthority(ISSUER, null, 'med', 'SAC admin (the issuer)'), true);
    expect(own.level).toBe('no-issuer');
    expect(own.quantumExposed).toBe(true);
  });

  it('lets the high threshold reach medium powers', () => {
    // Medium locked, high open: high can rewrite the medium threshold, so supply is not fixed.
    const r = assess(ISSUER, acct([ed(ISSUER, 1)], [10, 10, 1]), undefined, undefined);
    expect(power(r, 'mint').enabled).toBe(true);
    expect(power(r, 'rules').enabled).toBe(true);
    expect(power(r, 'freeze').enabled).toBe(true);
    expect(r.level).toBe('single-key');
  });

  it('does not let an open low threshold freeze when medium is locked', () => {
    // AUTH_REVOCABLE off, flags mutable, but nobody can reach medium (or high) to set it.
    const r = assess(ISSUER, acct([ed(ISSUER, 1)], [1, 10, 10]), undefined, undefined);
    expect(power(r, 'freeze').enabled).toBe(false);
    expect(power(r, 'freeze').note).not.toMatch(/can turn it on/);
    // With AUTH_REVOCABLE already set, the low threshold is enough.
    const rev = assess(ISSUER, acct([ed(ISSUER, 1)], [1, 10, 10], flags({ auth_revocable: true })), undefined, undefined);
    expect(power(rev, 'freeze').enabled).toBe(true);
    expect(power(rev, 'freeze').holders[0].minKeys).toBe(1);
    expect(rev.headline).toMatch(/freeze holders/);
    expect(rev.headline).not.toMatch(/create supply/);
  });

  it('needs the harder of medium and low to enable and then freeze', () => {
    // Low needs 3 keys, medium 1: enabling is cheap but the freeze itself needs 3 (no SAC route: admin is a contract).
    const signers = [ed('A', 1), ed('B', 1), ed('C', 1)];
    const r = assess(ISSUER, acct(signers, [3, 1, 3]), governor, false);
    expect(power(r, 'freeze').holders[0].minKeys).toBe(3);
    // When the issuer administers the SAC, set_authorized runs at its medium threshold.
    const sac = assess(ISSUER, acct(signers, [3, 1, 3], flags({ auth_revocable: true })), undefined, undefined);
    expect(power(sac, 'freeze').holders[0].minKeys).toBe(1);
  });

  it('keeps flags off when they are immutable', () => {
    const r = assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0], flags({ auth_immutable: true })), undefined, undefined);
    expect(power(r, 'freeze').enabled).toBe(false);
    expect(power(r, 'freeze').note).toMatch(/immutable/);
    expect(power(r, 'rules').note).toMatch(/flags are immutable/);
  });

  it('does not claim the issuer can set_admin when another contract is the SAC admin', () => {
    // USDC-like: multisig issuer, SAC admin is a custom contract.
    const custom: Authority = { kind: 'contract', address: governor.address, role: 'SAC admin contract', minKeys: 1, keys: [], quantumExposed: false, summary: 'custom contract' };
    const r = assess(ISSUER, acct([ed('A', 1), ed('B', 1), ed('C', 1)], [2, 2, 2], flags({ auth_revocable: true, auth_clawback_enabled: true })), custom, false);
    const rules = power(r, 'rules').note;
    expect(rules).not.toMatch(/set_admin at the issuer/);
    expect(rules).toMatch(/SAC admin/);
    const own = assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0]), undefined, true);
    expect(power(own, 'rules').note).toMatch(/set_admin at the issuer medium threshold/);
  });

  it('notes the locked issuer of an AQUA-like asset without promising a freeze', () => {
    const r = assess(ISSUER, acct([ed(ISSUER, 0)], [0, 0, 0]), undefined, undefined);
    expect(r.level).toBe('fixed');
    expect(power(r, 'freeze').note).not.toMatch(/can turn it on/);
    expect(power(r, 'clawback').note).not.toMatch(/could/);
  });

  it('never calls an issuer with a pre-authorised transaction signer locked', () => {
    // Master weight 0, but a pre-set transaction of unknown content can still reach every threshold.
    const r = assess(ISSUER, acct([ed(ISSUER, 0), preauth('TPRE', 1)], [1, 1, 1]), undefined, undefined);
    expect(r.level).not.toBe('fixed');
    expect(r.level).toBe('single-key');
    expect(power(r, 'mint').enabled).toBe(true);
    expect(power(r, 'rules').enabled).toBe(true);
    expect(r.quantumExposed).toBe(false);
    expect(r.headline).toMatch(/^A pre-authorised transaction \(content unknown\)/);
    expect(r.notes.join(' ')).toMatch(/only its hash is on the ledger/);
    // A custom-contract SAC admin does not hide a pre-auth signer that acts alone.
    const custom: Authority = { kind: 'contract', address: governor.address, role: 'SAC admin contract', minKeys: 1, keys: [], quantumExposed: false, summary: 'custom contract' };
    const withAdmin = assess(ISSUER, acct([ed(ISSUER, 0), preauth('TPRE', 1)], [1, 1, 1]), custom, false);
    expect(withAdmin.level).toBe('single-key');
  });

  it('does not call a set with a hash-preimage signer classical or Ed25519', () => {
    const multi = assess(ISSUER, acct([ed('A', 1), hash('XH', 1)], [2, 2, 2]), undefined, undefined);
    expect(multi.level).toBe('multisig');
    expect(multi.headline).not.toMatch(/Classical|Ed25519/);
    expect(multi.headline).toMatch(/^Multisig with a hash-preimage signer/);
    expect(multi.notes.join(' ')).toMatch(/preimage becomes public/);
    const solo = assess(ISSUER, acct([ed(ISSUER, 0), hash('XH', 1)], [1, 1, 1]), undefined, undefined);
    expect(solo.headline).toMatch(/^One hash-preimage signer/);
    expect(solo.quantumExposed).toBe(false);
    // Only Ed25519 keys count towards "one Ed25519 key can create supply".
    expect(soloEd25519(power(solo, 'mint').holders[0])).toBe(false);
    const ed1 = assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0]), undefined, undefined);
    expect(soloEd25519(power(ed1, 'mint').holders[0])).toBe(true);
    expect(multi.headline.startsWith('Classical multisig')).toBe(false);
    const classic = assess(ISSUER, acct([ed('A', 1), ed('B', 1)], [2, 2, 2]), undefined, undefined);
    expect(classic.headline).toBe('Classical multisig: 2 of 2 keys');
    expect(classic.notes).toEqual([]);
  });

  it('calls it a custom contract only when every active authority is a contract', () => {
    const custom: Authority = { kind: 'contract', address: governor.address, role: 'SAC admin contract', minKeys: 1, keys: [], quantumExposed: false, summary: 'custom contract' };
    // Unlocked issuers that are not quantum-exposed and need 2 signers: still multisig beside the custom admin.
    const hashes = assess(ISSUER, acct([hash('H1', 1), hash('H2', 1)], [2, 2, 2]), custom, false);
    expect(hashes.level).toBe('multisig');
    expect(hashes.quantumExposed).toBe(false);
    expect(hashes.headline).toMatch(/^Multisig with a hash-preimage signer: 2 of 2 signers/);
    const mixed = assess(ISSUER, acct([ed('A', 1), hash('H', 1)], [2, 2, 2]), custom, false);
    expect(mixed.level).toBe('multisig');
    const pre = assess(ISSUER, acct([ed('A', 1), preauth('P', 1)], [2, 2, 2]), custom, false);
    expect(pre.level).toBe('multisig');
    // Locked issuer: only the contract can act.
    expect(assess(ISSUER, acct([ed(ISSUER, 0)], [1, 1, 1]), custom, false).level).toBe('custom-contract');
  });

  it('gives a separate SAC admin account the same signer notes as the issuer', () => {
    const ADMIN = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
    const issuer = acct([ed('A', 1), ed('B', 1)], [2, 2, 2]);
    const admin = effective(ADMIN, acct([ed(ADMIN, 1), preauth('TPRE', 1), hash('XH', 1)], [2, 2, 2]), 'med', 'SAC admin account');
    const r = assess(ISSUER, issuer, admin, false);
    const notes = r.notes.join(' ');
    expect(notes).toMatch(/^The SAC admin account \(GBRP…OX2H\) has 1 pre-authorised transaction signer/);
    expect(notes).toMatch(/only its hash is on the ledger/);
    expect(notes).toMatch(/The SAC admin account \(GBRP…OX2H\) has 1 hash-preimage signer/);
    expect(notes).toMatch(/preimage becomes public/);
    expect(notes).not.toMatch(/The issuer has/);
    // An admin that is the issuer is not described twice.
    const same = acct([ed(ISSUER, 1), preauth('TPRE', 1)], [2, 2, 2]);
    expect(assess(ISSUER, same, { ...effective(ISSUER, same, 'med', 'issuer account'), role: 'SAC admin (the issuer)' }, true).notes).toHaveLength(1);
  });

  it('notes who can approve new holders when AUTH_REQUIRED is set', () => {
    const open = assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0], flags({ auth_required: true })), undefined, undefined);
    expect(open.flags.authRequired).toBe(true);
    expect(open.powers.map((p) => p.id)).toEqual(['mint', 'freeze', 'clawback', 'rules']);
    expect(open.notes).toEqual([
      `AUTH_REQUIRED is set: new holders need the issuer's approval (trustline authorization, low threshold) before they can hold the asset. Who can approve: issuer account: one Ed25519 key (GACQ…KG7N).`,
    ]);
    const custom: Authority = { kind: 'contract', address: governor.address, role: 'SAC admin contract', minKeys: 1, keys: [], quantumExposed: false, summary: 'custom contract' };
    const locked = assess(ISSUER, acct([ed(ISSUER, 0)], [1, 1, 1], flags({ auth_required: true })), custom, false);
    expect(locked.notes[0]).toMatch(/Who can approve: SAC admin contract: custom contract \(CAEQ…TD2L\)\.$/);
    const nobody = assess(ISSUER, acct([ed(ISSUER, 0)], [1, 1, 1], flags({ auth_required: true })), undefined, undefined);
    expect(nobody.notes[0]).toMatch(/No key or contract can give that approval, so new trustlines stay unauthorized/);
    expect(assess(ISSUER, acct([ed(ISSUER, 1)], [0, 0, 0]), undefined, undefined).notes).toEqual([]);
  });

  it('lets a separate SAC admin freeze once the issuer turns AUTH_REVOCABLE on', () => {
    // soroban-env-host SAC: set_authorized(false) reads the issuer's live AUTH_REVOCABLE flag.
    const custom: Authority = { kind: 'contract', address: governor.address, role: 'SAC admin contract', minKeys: 1, keys: [], quantumExposed: false, summary: 'custom contract' };
    const r = assess(ISSUER, acct([ed(ISSUER, 1)], [10, 1, 10]), custom, false);
    // The issuer's low threshold is out of reach, so only the SAC admin route can freeze.
    const f = power(r, 'freeze');
    expect(f.enabled).toBe(true);
    expect(f.holders.map((h) => h.address)).toEqual([governor.address]);
    expect(f.holders[0].role).toMatch(/once the issuer turns on AUTH_REVOCABLE/);
    expect(f.note).toMatch(/SAC admin can freeze/);
    // Immutable flags or an issuer that cannot reach medium: the admin can never freeze.
    expect(power(assess(ISSUER, acct([ed(ISSUER, 1)], [10, 1, 10], flags({ auth_immutable: true })), custom, false), 'freeze').enabled).toBe(false);
    expect(power(assess(ISSUER, acct([ed(ISSUER, 0)], [1, 1, 1]), custom, false), 'freeze').enabled).toBe(false);
  });

  it('never writes a note that someone can act on a power with no holders', () => {
    const custom: Authority = { kind: 'contract', address: governor.address, role: 'SAC admin contract', minKeys: 1, keys: [], quantumExposed: false, summary: 'custom contract' };
    const lockedAdmin: Authority = { ...custom, kind: 'account', minKeys: 0, summary: 'locked' };
    const admins: [Authority | undefined, boolean | undefined][] = [[undefined, undefined], [undefined, true], [custom, false], [lockedAdmin, false], [governor, false]];
    // Enabling clawback for future trustlines is not a clawback of current balances, so that note may stay.
    const claims = /can turn it on|creates supply|can also call|set_admin at the issuer|set_admin only by/;
    let checked = 0;
    for (const w of [0, 1]) {
      for (const t of [[0, 0, 0], [1, 10, 10], [10, 10, 1], [10, 1, 10], [10, 10, 10]] as [number, number, number][]) {
        for (const f of [{}, { auth_revocable: true }, { auth_immutable: true }, { auth_revocable: true, auth_clawback_enabled: true }]) {
          for (const [admin, isIssuer] of admins) {
            const r = assess(ISSUER, acct([ed(ISSUER, w)], t, flags(f)), admin, isIssuer);
            for (const p of r.powers) {
              if (!p.enabled) expect(p.note, `${p.id} w=${w} t=${t} ${JSON.stringify(f)} admin=${admin?.summary}`).not.toMatch(claims);
              checked++;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

const power = (r: ReturnType<typeof assess>, id: string) => r.powers.find((p) => p.id === id)!;

describe('Reporter.contractAuthority', () => {
  const SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
  const V2 = Object.keys(BALLAST_WASM)[0]; // current release
  const V1 = '5af9be31c8ed4ae3121cb39cf8df04b85f9aced9c2445464e06a487fedf23dc5';
  const cfg = (threshold: number, n: number, control = threshold) =>
    nativeToScVal({
      asset: SAC,
      operational_threshold: xdr.ScVal.scvU32(threshold),
      control_threshold: xdr.ScVal.scvU32(control),
      signers: Array.from({ length: n }, () => ({ ml_dsa_pk: Buffer.alloc(32) })),
      policy: { mint_window_secs: 1n, mint_window_limit: 1n, supply_cap: 1n, timelock_secs: 1n },
    });
  // No network: the RPC reads are replaced.
  const stub = (wasmHash: string, config: xdr.ScVal | null): Reporter => {
    const r = new Reporter();
    Object.assign(r, { code: async () => ({ wasmHash }), view: async () => config });
    return r;
  };

  it('recognises the current release and flags a 1-of-1 governor', async () => {
    const two = await stub(V2, cfg(2, 3)).contractAuthority(governor.address, 'SAC admin contract', SAC);
    expect(two.governor?.release).toBe(BALLAST_WASM[V2]);
    expect(two.summary).toBe('Ballast Governor: 2 of 3 ML-DSA-65 signers');
    expect(two.minKeys).toBe(2);
    const split = await stub(V2, cfg(2, 3, 3)).contractAuthority(governor.address, 'SAC admin contract', SAC);
    expect(split.summary).toBe('Ballast Governor: 2 of 3 ML-DSA-65 signers, 3 of 3 for admin, policy and signer changes');
    expect(split.minKeys).toBe(2);
    const one = await stub(V2, cfg(1, 1)).contractAuthority(governor.address, 'SAC admin contract', SAC);
    expect(one.summary).toMatch(/1 of 1: a single ML-DSA-65 key/);
  });
  it('treats the retired v0.1.0 build as a custom contract', async () => {
    const a = await stub(V1, cfg(2, 3)).contractAuthority(governor.address, 'SAC admin contract', SAC);
    expect(a.governor).toBeUndefined();
    expect(a.summary).toMatch(/custom contract/);
  });
  it('fails loudly when the governor config cannot be read', async () => {
    await expect(stub(V2, null).contractAuthority(governor.address, 'SAC admin contract', SAC)).rejects.toThrow(/config/);
  });
});

describe('Reporter.contractAuthority inspection', () => {
  const ADMIN = 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L';
  const CUSTOM = 'ab'.repeat(32);
  const OWNER = ISSUER;
  const T = xdr.ScSpecTypeDef;
  const optAddr = () => T.scSpecTypeOption(new xdr.ScSpecTypeOption({ valueType: T.scSpecTypeAddress() }));
  const fn = (name: string, inputs: xdr.ScSpecTypeDef[] = [], outputs: xdr.ScSpecTypeDef[] = []) =>
    xdr.ScSpecEntry.scSpecEntryFunctionV0(
      new xdr.ScSpecFunctionV0({
        doc: '',
        name,
        inputs: inputs.map((type, i) => new xdr.ScSpecFunctionInputV0({ doc: '', name: `a${i}`, type })),
        outputs,
      }),
    );
  const hash32 = () => T.scSpecTypeBytesN(new xdr.ScSpecTypeBytesN({ n: 32 }));
  const addrVal = (a: string) => new Address(a).toScVal();
  // Stubs every network read: code hash, spec, simulations and Horizon accounts.
  const stub = (entries: xdr.ScSpecEntry[], views: Record<string, xdr.ScVal | null>, accounts: Record<string, HorizonAccount | null> = {}, fail = false) => {
    const r = new Reporter();
    const calls: string[] = [];
    Object.assign(r, {
      retryMs: 0,
      code: async (id: string) => ({ wasmHash: id === ADMIN ? CUSTOM : 'cd'.repeat(32) }),
      spec: async () => {
        if (fail) throw new Error('rpc 503');
        return new contract.Spec(entries);
      },
      view: async (_id: string, m: string) => {
        calls.push(m);
        return views[m] ?? null;
      },
      account: async (a: string) => accounts[a] ?? null,
    });
    return { r, calls };
  };

  it('resolves a G account role to its keys', async () => {
    const { r } = stub([fn('get_owner', [], [optAddr()]), fn('pause')], { get_owner: addrVal(OWNER) }, { [OWNER]: acct([ed(OWNER, 1)], [0, 0, 0]) });
    const a = await r.contractAuthority(ADMIN, 'SAC admin contract');
    expect(a.inspection?.codeHash).toBe(CUSTOM);
    expect(a.inspection?.functions).toEqual(['get_owner', 'pause']);
    expect(a.inspection?.roles).toEqual([
      { name: 'get_owner', address: OWNER, kind: 'account', summary: 'one Ed25519 key', minKeys: 1, quantumExposed: true },
    ]);
    expect(a.inspection?.upgradeable).toBe(false);
    expect(a.summary).toBe('custom contract (no upgrade function; owner: one Ed25519 key)');
    // The contract itself is not called quantum-exposed: its code decides what a role can do.
    expect(a.quantumExposed).toBe(false);
  });

  it('marks a contract role holder by kind and code hash only', async () => {
    const OTHER = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const { r } = stub([fn('admin', [], [T.scSpecTypeAddress()])], { admin: addrVal(OTHER) });
    const a = await r.contractAuthority(ADMIN, 'SAC admin contract');
    expect(a.inspection?.roles).toEqual([{ name: 'admin', address: OTHER, kind: 'contract', summary: `contract with code ${'cd'.repeat(4)}…`, wasmHash: 'cd'.repeat(32) }]);
  });

  it('detects upgrade functions', async () => {
    const byName = await stub([fn('upgrade', [hash32()])], {}).r.contractAuthority(ADMIN, 'x');
    expect(byName.inspection?.upgradeable).toBe(true);
    const byHash = await stub([fn('upgrade_code', [hash32()])], {}).r.contractAuthority(ADMIN, 'x');
    expect(byHash.inspection?.upgradeable).toBe(true);
    expect(byHash.summary).toBe('custom contract (exports upgrade)');
    const noHash = await stub([fn('upgrade_code', [T.scSpecTypeU32()])], {}).r.contractAuthority(ADMIN, 'x');
    expect(noHash.inspection?.upgradeable).toBe(false);
  });

  it('marks code behind a CAP-85 reference as replaceable and resolves its code owner', async () => {
    const OTHER = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const { r } = stub([fn('pause')], {}, { [OWNER]: acct([ed(OWNER, 1)], [0, 0, 0]) });
    const owned = (codeOwner: string) => Object.assign(r, { code: async (id: string) => (id === ADMIN ? { wasmHash: CUSTOM, codeOwner } : { wasmHash: 'cd'.repeat(32) }) });
    const a = await owned(OWNER).contractAuthority(ADMIN, 'SAC admin contract');
    expect(a.inspection?.upgradeable).toBe(true);
    expect(a.inspection?.codeOwner).toEqual({ name: 'code owner', address: OWNER, kind: 'account', summary: 'one Ed25519 key', minKeys: 1, quantumExposed: true });
    expect(a.summary).toBe('custom contract (code can be replaced by its code owner, one Ed25519 key)');
    const c = await owned(OTHER).contractAuthority(ADMIN, 'SAC admin contract');
    expect(c.inspection?.codeOwner).toEqual({ name: 'code owner', address: OTHER, kind: 'contract', summary: `contract with code ${'cd'.repeat(4)}…`, wasmHash: 'cd'.repeat(32) });
    // Without a readable spec the owner is still named.
    Object.assign(r, { spec: async () => Promise.reject(new Error('rpc 503')) });
    expect((await owned(OWNER).contractAuthority(ADMIN, 'x')).summary).toBe('custom contract whose code can be replaced by its code owner GACQ…KG7N (CAP-85 reference)');
  });

  it('leaves inspection undefined when the RPC fails', async () => {
    const a = await stub([], {}, {}, true).r.contractAuthority(ADMIN, 'SAC admin contract');
    expect(a.inspection).toBeUndefined();
    expect(a.summary).toBe('custom contract: its code decides; review it');
  });

  it('reads no role from functions with arguments, non-address returns or other names', async () => {
    const { r, calls } = stub(
      [
        fn('get_owner', [T.scSpecTypeAddress()], [optAddr()]),
        fn('owner', [], [T.scSpecTypeBool()]),
        fn('treasury', [], [optAddr()]),
        fn('get_admin', [], [optAddr()]),
        fn('pauser', [], [optAddr()]),
      ],
      { owner: xdr.ScVal.scvBool(true), treasury: addrVal(OWNER), get_admin: xdr.ScVal.scvVoid() },
    );
    const a = await r.contractAuthority(ADMIN, 'x');
    // get_admin is unset (None) and pauser fails to simulate: neither yields a role.
    expect(calls.sort()).toEqual(['get_admin', 'pauser']);
    expect(a.inspection?.roles).toEqual([]);
  });
});

describe('Reporter failover', () => {
  const SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
  afterEach(() => vi.unstubAllGlobals());
  const withServers = (...servers: object[]): Reporter => {
    const r = new Reporter();
    Object.assign(r, { servers, backoffMs: 0 });
    return r;
  };

  it('moves to the next RPC on a rate limit or network error', async () => {
    const calls: string[] = [];
    const busy = { getContractInstance: async () => (calls.push('busy'), Promise.reject(Object.assign(new Error('429 Too Many Requests'), { status: 429 }))) };
    const ok = { getContractInstance: async () => (calls.push('ok'), {}) };
    expect(await withServers(busy, ok).sacDeployed(SAC)).toBe(true);
    expect(calls).toEqual(['busy', 'ok']);
  });

  it('takes "not found" as an answer, not a failure', async () => {
    const calls: string[] = [];
    const missing = { getContractInstance: async () => (calls.push('missing'), Promise.reject(new Error('Could not obtain contract instance'))) };
    const ok = { getContractInstance: async () => (calls.push('ok'), {}) };
    expect(await withServers(missing, ok).sacDeployed(SAC)).toBe(false);
    expect(calls).toEqual(['missing']);
  });

  it('gives up after a bounded number of tries', async () => {
    let n = 0;
    const down = { getContractInstance: async () => (n++, Promise.reject(new Error('ECONNRESET'))) };
    await expect(withServers(down, down, down).sacDeployed(SAC)).rejects.toThrow(/ECONNRESET/);
    expect(n).toBe(3);
  });

  it('falls back to a Horizon mirror on 429 and treats 404 as a merged account', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      seen.push(url);
      if (url.startsWith(MAINNET.horizon)) return new Response('', { status: 429 });
      return new Response(JSON.stringify(acct([ed(ISSUER, 1)], [0, 0, 0])), { status: 200 });
    });
    const MIRROR = 'https://horizon-mirror.example';
    const m = new Reporter({ ...MAINNET, horizonMirrors: [MIRROR] });
    Object.assign(m, { backoffMs: 0 });
    const a = await m.account(ISSUER);
    expect(a?.signers[0].key).toBe(ISSUER);
    expect(seen[1].startsWith(MIRROR)).toBe(true);
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    expect(await withServers().account(ISSUER)).toBeNull();
  });
});

describe('Reporter.report on an asset that does not exist', () => {
  // Every read is stubbed: the issuer exists, but nobody holds or wraps this code.
  const stub = (found: boolean, deployed: boolean): Reporter => {
    const r = new Reporter();
    Object.assign(r, {
      account: async () => acct([ed('A', 1), ed('B', 1)], [2, 2, 2]),
      assetStats: async () => (found ? { found, holders: 3, supply: '1.0000000' } : { found }),
      sacDeployed: async () => deployed,
      latestLedger: async () => 7,
      view: async () => new Address(ISSUER).toScVal(),
    });
    return r;
  };

  it('marks the report so the verdict reads as a statement about the account only', async () => {
    const fake = await stub(false, false).report('FAKE', ISSUER);
    expect(fake.exists).toBe(false);
    // The account facts are still reported.
    expect(fake.level).toBe('multisig');
    expect((await stub(true, false).report('REAL', ISSUER)).exists).toBe(true);
    // A deployed SAC is enough: the asset contract exists even without trustlines.
    expect((await stub(false, true).report('WRAP', ISSUER)).exists).toBe(true);
  });
});

describe('Reporter.report on native XLM', () => {
  // Only the ledger and the native SAC are read; an issuer read would fail ("native" is no account).
  const stub = (): Reporter => {
    const r = new Reporter();
    const fail = async () => Promise.reject(new Error('no issuer to read'));
    Object.assign(r, { account: fail, assetStats: fail, view: fail, sacDeployed: async () => true, latestLedger: async () => 7 });
    return r;
  };

  it('reports no issuer powers and a clear headline', async () => {
    const r = await stub().report('XLM', 'native');
    expect(r.native).toBe(true);
    expect(r.level).toBe('fixed');
    expect(r.headline).toBe('Native XLM: no issuer; supply follows protocol rules');
    expect(r.exists).toBe(true);
    expect(r.quantumExposed).toBe(false);
    expect(r.asset).toEqual({ code: 'XLM', issuer: 'native', contract: Asset.native().contractId(MAINNET.passphrase) });
    expect(r.powers.map((p) => p.id)).toEqual(['mint', 'freeze', 'clawback', 'rules']);
    expect(r.powers.every((p) => !p.enabled && !p.holders.length)).toBe(true);
    expect(r.sac).toEqual({ deployed: true });
    expect(r.evidence.map((e) => e.url).join(' ')).not.toMatch(/accounts\/native/);
    expect(r.ledger).toBe(7);
    // The API forms of the report do not throw.
    expect(toApiAsset(r, 'now').links.liveReport).toBe('#/asset/public/XLM/native');
    expect(assetKey('XLM', 'native')).toBe('XLM-native');
  });

  it('treats an issued asset coded XLM as an issued asset', async () => {
    const r = new Reporter();
    Object.assign(r, {
      account: async () => acct([ed(ISSUER, 1)], [0, 0, 0]),
      assetStats: async () => ({ found: true, holders: 1 }),
      sacDeployed: async () => false,
      latestLedger: async () => 7,
    });
    const x = await r.report('XLM', ISSUER);
    expect(x.native).toBeUndefined();
    expect(x.level).toBe('single-key');
    expect(x.asset.contract).toBe(new Asset('XLM', ISSUER).contractId(MAINNET.passphrase));
  });
});
