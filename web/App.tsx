import { lazy, Suspense } from 'react';
import { useRoute } from './router.ts';
import { Network } from './pages/Network.tsx';
import { AssetReport } from './pages/AssetReport.tsx';

// The signing pages carry ML-DSA and are loaded on first visit.
const Govern = lazy(() => import('./pages/Govern.tsx').then((m) => ({ default: m.Govern })));
const Migrate = lazy(() => import('./pages/Migrate.tsx').then((m) => ({ default: m.Migrate })));
const Integrate = lazy(() => import('./pages/Integrate.tsx').then((m) => ({ default: m.Integrate })));

export function App() {
  const [page, ...rest] = useRoute();
  const tab = page ?? '';
  let body;
  if (page === 'asset' && rest.length >= 3) body = <AssetReport key={rest.join('/')} net={rest[0]} code={rest[1]} issuer={rest[2]} />;
  else if (page === 'govern') body = <Govern id={rest[0]} key={rest[0] ?? ''} />;
  else if (page === 'migrate') body = <Migrate />;
  else if (page === 'integrate') body = <Integrate />;
  else body = <Network />;

  const nav = (href: string, label: string, on: boolean) => (
    <a href={href} className={on ? 'on' : ''}>
      {label}
    </a>
  );
  return (
    <div className="shell">
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
      <header className="top">
        <a className="brand" href="#/">
          Ballast
        </a>
        <nav>
          {nav('#/', 'Network report', tab === '' || (tab === 'asset' && rest[0] !== 'testnet'))}
          {nav('#/migrate', 'Migrate', tab === 'migrate')}
          {nav('#/govern', 'Governor console', tab === 'govern' || (tab === 'asset' && rest[0] === 'testnet'))}
          {nav('#/integrate', 'For integrators', tab === 'integrate')}
        </nav>
        <span className="net">Reports: mainnet · Governor: testnet · Protocol 30</span>
      </header>
      <main id="main" tabIndex={-1}>
        <Suspense fallback={<p className="muted">Loading…</p>}>{body}</Suspense>
      </main>
      <footer>
        Ballast is an independent hackathon project, not affiliated with the Stellar Development Foundation or any issuer listed. Findings describe on-chain
        key configuration, not the security practices of any issuer. The governor contract is unaudited; testnet only.
      </footer>
    </div>
  );
}
