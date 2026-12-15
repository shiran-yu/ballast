import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Authority, type Level, type Report, assess } from '../lib/report.ts';
import { BADGE, TONE_HEX, assetKey, badgeSvg, toApiAsset, toApiIndex, toApiRecord } from '../lib/api.ts';

const ISSUER = 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
const ADMIN = 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L';
const SIGNER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';

const acct = (weights: number[], t: [number, number, number], revocable = false) => ({
  signers: weights.map((w, i) => ({ key: i ? SIGNER : ISSUER, weight: w, type: 'ed25519_public_key' as const })),
  thresholds: { low_threshold: t[0], med_threshold: t[1], high_threshold: t[2] },
  flags: { auth_required: false, auth_revocable: revocable, auth_immutable: false, auth_clawback_enabled: false },
});

const contractAdmin: Authority = {
  kind: 'contract',
  address: ADMIN,
  role: 'SAC admin contract',
  minKeys: 1,
  keys: [],
  quantumExposed: false,
  summary: 'custom contract: its code decides; review it',
};

function report(code: string, a: ReturnType<typeof acct>, admin?: Authority): Report {
  const x = assess(ISSUER, a, admin, admin ? false : undefined);
  return {
    asset: { code, issuer: ISSUER, contract: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' },
    network: 'public',
    exists: true,
    at: '2026-12-15T14:21:11.668Z',
    ledger: 66010633,
    flags: x.flags,
    issuer: x.issuer,
    issuerLow: x.issuerLow,
    issuerHigh: x.issuerHigh,
    sac: { deployed: !!admin, admin, adminIsIssuer: admin ? false : undefined },
    powers: x.powers,
    level: x.level,
    headline: x.headline,
    quantumExposed: x.quantumExposed,
    evidence: [{ label: 'Issuer account (Horizon JSON)', url: `https://horizon.stellar.org/accounts/${ISSUER}` }],
  };
}

const oneKey = report('USD', acct([1], [0, 0, 0], true));
const locked = report('LOCK', acct([0], [0, 0, 0]));
const withAdmin = report('ADM', acct([1, 1], [2, 2, 2]), contractAdmin);

describe('toApiRecord', () => {
  it('keeps the compact shape in a fixed key order', () => {
    const r = toApiRecord(withAdmin);
    expect(Object.keys(r)).toEqual(['code', 'issuer', 'contract', 'ledger', 'level', 'headline', 'quantumExposed', 'powers', 'sac']);
    expect(r.powers.map((p) => p.id)).toEqual(['mint', 'freeze', 'clawback', 'rules']);
    for (const p of r.powers) {
      expect(Object.keys(p)).toEqual(['id', 'enabled', 'holders']);
      for (const h of p.holders) expect(Object.keys(h)).toEqual(['kind', 'address', 'minKeys', 'summary']);
    }
    expect(r.sac).toEqual({ deployed: true, adminIsIssuer: false, admin: ADMIN });
  });

  it('maps a single-key issuer and a locked issuer', () => {
    const a = toApiRecord(oneKey);
    expect(a.level).toBe('single-key');
    expect(a.powers[0]).toEqual({ id: 'mint', enabled: true, holders: [{ kind: 'account', address: ISSUER, minKeys: 1, summary: 'one Ed25519 key' }] });
    expect(a.powers[1].enabled).toBe(true);
    const b = toApiRecord(locked);
    expect(b.level).toBe('fixed');
    expect(b.powers.every((p) => !p.enabled && p.holders.length === 0)).toBe(true);
    expect(b.sac).toEqual({ deployed: false, adminIsIssuer: null, admin: null });
  });

  it('drops signer keys, thresholds and anything not in the schema', () => {
    const json = JSON.stringify(toApiAsset(withAdmin, '2026-12-15T14:21:35.242Z'));
    expect(json).not.toContain(SIGNER);
    expect(json).not.toMatch(/"keys"|"threshold"|"weight"|"supply"|"holders":\d/);
    // No Stellar secret seed can appear.
    expect(json).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  });

  it('is stable: the same report gives byte-identical JSON regardless of power order', () => {
    const shuffled = { ...withAdmin, powers: [...withAdmin.powers].reverse() };
    expect(JSON.stringify(toApiRecord(shuffled))).toBe(JSON.stringify(toApiRecord(withAdmin)));
  });
});

describe('toApiAsset and toApiIndex', () => {
  const scan = {
    at: '2026-12-15T14:21:35.242Z',
    ledgers: [66010633, 66010638] as [number, number],
    assets: [
      { code: 'USD', issuer: ISSUER, report: oneKey },
      { code: 'BAD', issuer: ISSUER, error: 'rate limited' },
      { code: 'ADM', issuer: ISSUER, report: withAdmin },
      { code: 'LOCK', issuer: ISSUER, report: locked },
    ],
  };

  it('sorts rows by code then issuer and skips failed rows', () => {
    const i = toApiIndex(scan);
    expect(i.schema).toBe('ballast.issuer-control/v1');
    expect(i.snapshot).toEqual({ at: scan.at, ledgers: [66010633, 66010638] });
    expect(i.count).toBe(3);
    expect(i.assets.map((a) => a.code)).toEqual(['ADM', 'LOCK', 'USD']);
    const again = toApiIndex({ ...scan, assets: [...scan.assets].reverse() });
    expect(JSON.stringify(again)).toBe(JSON.stringify(i));
  });

  it('adds evidence and relative links to the per-asset file', () => {
    const f = toApiAsset(oneKey, scan.at);
    expect(f.evidence).toEqual(oneKey.evidence);
    expect(f.links).toEqual({ badge: `badges/USD-${ISSUER}.svg`, liveReport: `#/asset/public/USD/${ISSUER}` });
  });

  it('refuses names that are not a Stellar asset code and issuer', () => {
    expect(assetKey('USD', ISSUER)).toBe(`USD-${ISSUER}`);
    expect(() => assetKey('../x', ISSUER)).toThrow();
    expect(() => assetKey('USD', 'nope')).toThrow();
  });
});

describe('badgeSvg', () => {
  const levels = Object.keys(BADGE) as Level[];

  it('covers every level', () => {
    expect(levels.sort()).toEqual(['custom-contract', 'fixed', 'multisig', 'no-issuer', 'pq-governed', 'single-key']);
  });

  it.each(levels)('%s: standalone SVG with a title and the level word', (level) => {
    const svg = badgeSvg(level);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    expect(svg).toContain(`<title>issuer control: ${BADGE[level].word}</title>`);
    expect(svg).toContain(`>${BADGE[level].word}</text>`);
    expect(svg).toContain(`fill="${TONE_HEX[BADGE[level].tone]}"`);
    expect(svg).not.toMatch(/@import|url\(|href=/);
    // Every opened element is closed.
    const open = (svg.match(/<[a-z]+[\s>]/g) ?? []).length;
    const closed = (svg.match(/<\/[a-z]+>/g) ?? []).length + (svg.match(/\/>/g) ?? []).length;
    expect(open).toBe(closed);
  });

  it('uses the house status colours from styles.css', () => {
    const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
    for (const [tone, hex] of Object.entries(TONE_HEX)) expect(css).toContain(`--${tone}: ${hex};`);
  });
});
