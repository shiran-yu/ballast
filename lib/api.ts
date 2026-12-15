// Public, static integrator API: a compact form of the Issuer Control Report and a status badge.
// Pure functions only; scripts/publish.ts does the file I/O.
import type { Authority, Level, Power, Report } from './report.ts';

export const API_SCHEMA = 'ballast.issuer-control/v1';

export interface ApiHolder {
  kind: Authority['kind'];
  /** G… account or C… contract that holds the power. */
  address: string;
  /** Fewest keys that together can act (for a contract: 1, or the governor threshold). */
  minKeys: number;
  summary: string;
}

export interface ApiPower {
  id: Power['id'];
  enabled: boolean;
  holders: ApiHolder[];
}

/** One asset, as listed in index.json. */
export interface ApiRecord {
  code: string;
  issuer: string;
  /** Stellar Asset Contract id (deployed or not). */
  contract: string;
  /** Ledger the asset was read at; null if unknown. */
  ledger: number | null;
  level: Level;
  headline: string;
  /** True when some active power can be used with classical (Ed25519) keys alone. */
  quantumExposed: boolean;
  /** Always mint, freeze, clawback, rules, in that order. */
  powers: ApiPower[];
  sac: { deployed: boolean; adminIsIssuer: boolean | null; admin: string | null };
}

/** api/v1/assets/<CODE>-<ISSUER>.json */
export interface ApiAsset extends ApiRecord {
  schema: typeof API_SCHEMA;
  snapshot: { at: string };
  evidence: { label: string; url: string }[];
  /** Paths relative to the site root. */
  links: { badge: string; liveReport: string };
}

/** api/v1/index.json */
export interface ApiIndex {
  schema: typeof API_SCHEMA;
  snapshot: { at: string; ledgers: [number, number] | null };
  count: number;
  assets: ApiRecord[];
}

/** The parts of public/mainnet-scan.json this module reads. */
export interface ScanFile {
  at: string;
  ledgers?: [number, number];
  assets: { code: string; issuer: string; report?: Report; error?: string }[];
}

const POWER_ORDER: Power['id'][] = ['mint', 'freeze', 'clawback', 'rules'];

/** File stem for an asset; refuses anything that is not a Stellar code and issuer. */
export function assetKey(code: string, issuer: string): string {
  if (code === 'XLM' && issuer === 'native') return 'XLM-native';
  if (!/^[A-Za-z0-9]{1,12}$/.test(code)) throw new Error(`bad asset code: ${code}`);
  if (!/^G[A-Z2-7]{55}$/.test(issuer)) throw new Error(`bad issuer: ${issuer}`);
  return `${code}-${issuer}`;
}

// Keys are written in a fixed order so reruns produce identical files.
export function toApiRecord(r: Report): ApiRecord {
  const powers = [...r.powers].sort((a, b) => POWER_ORDER.indexOf(a.id) - POWER_ORDER.indexOf(b.id));
  return {
    code: r.asset.code,
    issuer: r.asset.issuer,
    contract: r.asset.contract,
    ledger: r.ledger ?? null,
    level: r.level,
    headline: r.headline,
    quantumExposed: r.quantumExposed,
    powers: powers.map((p) => ({
      id: p.id,
      enabled: p.enabled,
      holders: p.holders.map((h) => ({ kind: h.kind, address: h.address, minKeys: h.minKeys, summary: h.summary })),
    })),
    sac: {
      deployed: r.sac.deployed,
      adminIsIssuer: r.sac.adminIsIssuer ?? null,
      admin: r.sac.admin?.address ?? null,
    },
  };
}

export function toApiAsset(r: Report, snapshotAt: string): ApiAsset {
  const key = assetKey(r.asset.code, r.asset.issuer);
  return {
    schema: API_SCHEMA,
    snapshot: { at: snapshotAt },
    ...toApiRecord(r),
    evidence: r.evidence.map((e) => ({ label: e.label, url: e.url })),
    links: { badge: `badges/${key}.svg`, liveReport: `#/asset/public/${r.asset.code}/${r.asset.issuer}` },
  };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function toApiIndex(scan: ScanFile): ApiIndex {
  const assets = scan.assets
    .flatMap((a) => (a.report ? [toApiRecord(a.report)] : []))
    .sort((a, b) => cmp(a.code, b.code) || cmp(a.issuer, b.issuer));
  return {
    schema: API_SCHEMA,
    snapshot: { at: scan.at, ledgers: scan.ledgers ? [scan.ledgers[0], scan.ledgers[1]] : null },
    count: assets.length,
    assets,
  };
}

// Badge colours mirror the status tokens in web/styles.css (a test pins them).
export const TONE_HEX = { ink: '#191919', crit: '#b8282a', warn: '#8a5a00', good: '#0a7d1c', neutral: '#5c5c5c' } as const;
type Tone = Exclude<keyof typeof TONE_HEX, 'ink'>;

export const BADGE: Record<Level, { word: string; tone: Tone }> = {
  'single-key': { word: 'one key', tone: 'crit' },
  multisig: { word: 'multisig', tone: 'warn' },
  'custom-contract': { word: 'custom contract', tone: 'neutral' },
  'pq-governed': { word: 'PQ governed', tone: 'good' },
  fixed: { word: 'locked', tone: 'neutral' },
  'no-issuer': { word: 'no issuer', tone: 'neutral' },
};

const BADGE_LABEL = 'issuer control';
const FONT = "'Helvetica Neue',Helvetica,Arial,sans-serif";

// Approximate advance widths at 11px; textLength then pins the run to this width in any font.
function textWidth(s: string): number {
  let w = 0;
  for (const c of s) w += c === ' ' ? 3.1 : /[ijlft.,'|!]/.test(c) ? 3.2 : /[mwMW]/.test(c) ? 9 : /[A-Z]/.test(c) ? 7.4 : 6.2;
  return Math.round(w);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Flat two-part badge: "issuer control" | level word, in the house status colour. */
export function badgeSvg(level: Level): string {
  const { word, tone } = BADGE[level];
  const pad = 6;
  const lt = textWidth(BADGE_LABEL);
  const rt = textWidth(word);
  const lw = lt + 2 * pad;
  const rw = rt + 2 * pad;
  const label = esc(`${BADGE_LABEL}: ${word}`);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${lw + rw}" height="20" viewBox="0 0 ${lw + rw} 20" role="img" aria-label="${label}">`,
    `<title>${label}</title>`,
    `<g shape-rendering="crispEdges">`,
    `<rect width="${lw}" height="20" fill="${TONE_HEX.ink}"/>`,
    `<rect x="${lw}" width="${rw}" height="20" fill="${TONE_HEX[tone]}"/>`,
    `</g>`,
    `<g fill="#ffffff" font-family="${FONT}" font-size="11" text-anchor="middle">`,
    `<text x="${lw / 2}" y="14" textLength="${lt}" lengthAdjust="spacingAndGlyphs">${esc(BADGE_LABEL)}</text>`,
    `<text x="${lw + rw / 2}" y="14" textLength="${rt}" lengthAdjust="spacingAndGlyphs">${esc(word)}</text>`,
    `</g>`,
    `</svg>`,
    '',
  ].join('\n');
}
