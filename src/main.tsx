import '@fontsource-variable/manrope';
import './styles.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowLeftRight, BarChart3, Boxes, ClipboardList, House, LayoutGrid, LogOut, Megaphone, Receipt, Settings2, ShoppingCart, UserRound, Users, Wallet } from 'lucide-react';
import { lang, LANGS, setLang, t } from './i18n.ts';
import { ApiError, flush, get, load, post, queued, store, type Any, type Queued } from './lib.ts';
import { Ctx, Field, Loading, Modal, Select, Text, type App } from './ui.tsx';
import { Pos } from './pos.tsx';
import { Sales } from './sales.tsx';
import { Products } from './products.tsx';
import { Warehouse } from './warehouse.tsx';
import { Customers } from './customers.tsx';
import { Marketing } from './marketing.tsx';
import { Dashboard, Finance, Reports } from './reports.tsx';
import { Account } from './account.tsx';
import { Settings } from './settings.tsx';
import { SapPage } from './sap.tsx';

const NAV: { path: string; label: string; icon: any; any: string[]; view: () => React.ReactNode }[] = [
  { path: 'home', label: 'Dashboard', icon: House, any: ['reports.view'], view: () => <Dashboard /> },
  { path: 'till', label: 'Till', icon: ShoppingCart, any: ['sales.sell'], view: () => <Pos /> },
  { path: 'sales', label: 'Sales', icon: Receipt, any: ['sales.history', 'sales.return', 'shift.manage'], view: () => <Sales /> },
  { path: 'products', label: 'Products', icon: Boxes, any: ['products.view'], view: () => <Products /> },
  { path: 'warehouse', label: 'Warehouse', icon: ClipboardList, any: ['stock.view'], view: () => <Warehouse /> },
  { path: 'customers', label: 'Customers', icon: Users, any: ['customers.view'], view: () => <Customers /> },
  { path: 'marketing', label: 'Marketing', icon: Megaphone, any: ['marketing.manage'], view: () => <Marketing /> },
  { path: 'money', label: 'Money', icon: Wallet, any: ['finance.view'], view: () => <Finance /> },
  { path: 'reports', label: 'Reports', icon: BarChart3, any: ['reports.view'], view: () => <Reports /> },
  { path: 'sap', label: 'SAP', icon: ArrowLeftRight, any: ['settings.manage'], view: () => <SapPage /> },
  { path: 'settings', label: 'Settings', icon: Settings2, any: ['settings.manage'], view: () => <Settings /> },
];

const Mark = () => <svg viewBox="40 45 600 600" className="mark" aria-hidden><g fill="#fc6902" stroke="#fc6902" strokeWidth="10" strokeLinejoin="round"><path d="M300 62 L62 200 L62 455 Q300 340 300 62 Z" /><path d="M380 62 L618 200 L618 455 Q380 340 380 62 Z" /><path d="M135 510 Q340 385 545 510 L340 628 Z" /></g></svg>;
const LangPick = () => <Select aria-label={t('Language')} value={lang()} options={LANGS} onChange={(v) => { setLang(v); location.reload(); }} />;

function Auth({ ready, code, onDone }: { ready: boolean; code?: boolean; onDone: () => void }) {
  const [d, setD] = useState<Any>({ company: '', shop: '', name: '', login: '', password: '', code: '' }), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const f = (k: string, label: string, p: any = {}) => <Field label={t(label)} hint={p.hint}><Text required value={d[k]} onChange={(v) => setD({ ...d, [k]: v })} {...p} /></Field>;
  return (
    <main className="auth">
      <div className="auth-top"><span className="brand"><Mark />MG</span><LangPick /></div>
      <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(''); try { await post(ready ? '/login' : '/setup', d); onDone(); } catch (x) { setErr((x as Error).message); setBusy(false); } }}>
        <h1>{t(ready ? 'Sign in' : 'Set up your shop')}</h1>
        {!ready && <><p>{t('This creates the owner account. You can add shops and employees later.')}</p>{code && f('code', 'Setup code', { autoComplete: 'off', hint: t('The SETUP_CODE value from the server settings') })}{f('company', 'Company name')}{f('shop', 'First shop')}{f('name', 'Your name', { autoComplete: 'name' })}</>}
        {f('login', 'Login', { autoComplete: 'username', autoCapitalize: 'none' })}
        {f('password', 'Password', { type: 'password', autoComplete: ready ? 'current-password' : 'new-password', minLength: ready ? 1 : 8, hint: ready ? undefined : t('At least 8 characters') })}
        {err && <p className="error" role="alert">{t(err)}</p>}
        <button className="btn primary big" disabled={busy}>{t(ready ? 'Sign in' : 'Create shop')}</button>
      </form>
    </main>
  );
}

function Shell({ boot, reload, online, setOnline, signOut }: { boot: Any; reload: () => Promise<void>; online: boolean; setOnline: (v: boolean) => void; signOut: () => Promise<void> }) {
  const [path, setPath] = useState(location.hash.slice(2)), [shop, setShopRaw] = useState(() => { const s = localStorage.getItem('shop'); return boot.shops.some((x: Any) => x.id === s) ? s! : boot.shops[0]?.id; });
  const [toasts, setToasts] = useState<{ id: number; m: string; bad?: boolean }[]>([]), [more, setMore] = useState(false), [waiting, setWaiting] = useState<Queued[]>([]), [showWaiting, setShowWaiting] = useState(false), n = useRef(0);
  const can = useCallback((p: string) => boot.user.is_owner || boot.user.permissions.includes(p), [boot]);
  const toast = useCallback((m: string, bad?: boolean) => { const id = ++n.current; setToasts((x) => [...x.slice(-2), { id, m, bad }]); setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), bad ? 7000 : 3500); }, []);
  const go = useCallback((p: string) => { location.hash = `/${p}`; }, []);
  useEffect(() => { const h = () => { setPath(location.hash.slice(2)); setMore(false); }; addEventListener('hashchange', h); return () => removeEventListener('hashchange', h); }, []);

  // Watch the connection, and send sales that were made without one.
  useEffect(() => {
    let live = true;
    const tick = async () => {
      let up = false;
      try { await get('/state'); up = true; } catch (e) { up = !(e as ApiError).offline; }
      if (!live) return;
      setOnline(up);
      if (up) { const sent = await flush(boot.user.id).catch(() => 0); if (sent && live) { toast(`${t('Offline sales sent')}: ${sent}`); void reload(); } }
      const list = await queued().catch(() => []); if (live) setWaiting(list);
    };
    void tick(); const i = setInterval(tick, 10_000); addEventListener('online', tick); addEventListener('sale-queued', tick);
    return () => { live = false; clearInterval(i); removeEventListener('online', tick); removeEventListener('sale-queued', tick); };
  }, [boot.user.id]);

  const items = NAV.filter((x) => x.any.some(can)), root = path.split('/')[0];
  const own = root === 'account', page = own ? undefined : items.find((x) => x.path === root) ?? items[0];
  // On a phone the bottom bar holds the four everyday sections; the rest are in the menu.
  const everyday = ['home', 'products', 'till', 'sales'], first = [...everyday.map((p) => items.find((x) => x.path === p)), ...items.filter((x) => !everyday.includes(x.path))].filter(Boolean).slice(0, 4) as typeof items, others = items.filter((x) => !first.includes(x));
  const app: App = useMemo(() => ({ boot, reload, shop, setShop: (s) => { localStorage.setItem('shop', s); setShopRaw(s); }, can, toast, online, go }), [boot, reload, shop, can, toast, online, go]);
  const link = (x: (typeof NAV)[0]) => <a key={x.path} href={`#/${x.path}`} aria-current={x === page ? 'page' : undefined}><x.icon size={20} aria-hidden /><span>{t(x.label)}</span></a>;
  const account = <><div className="who"><b>{boot.user.name}</b><small>{boot.company}</small></div><LangPick /><a className="btn ghost" href="#/account" aria-current={own ? 'page' : undefined}><UserRound size={18} aria-hidden />{t('My account')}</a><button className="btn ghost" onClick={() => void signOut().catch((e) => toast(t(e.message), true))}><LogOut size={18} aria-hidden />{t('Sign out')}</button></>;
  return (
    <Ctx.Provider value={app}>
      <div className="shell">
        <aside><div className="brand"><Mark />MG</div>
          {boot.shops.length > 1 && <Select className="shop" aria-label={t('Shop')} value={shop} options={boot.shops} onChange={app.setShop} />}
          <nav aria-label={t('Main menu')}>{items.map(link)}</nav><div className="account">{account}</div></aside>
        <main>
          {(!online || waiting.length > 0) && <button className={`net ${online ? '' : 'off'}`} onClick={() => setShowWaiting(true)}>{!online && t('No connection. The till keeps working.')} {waiting.length > 0 && `${t('Sales waiting to be sent')}: ${waiting.length}`}</button>}
          {own ? <div className="view"><Account /></div> : page ? <div key={`${page.path}-${page.path === 'till' ? '' : shop}`} className="view">{page.view()}</div> : <div className="empty">{t('Your role has no access to any section. Ask the owner.')}</div>}
        </main>
        <nav className="bottom" aria-label={t('Main menu')}>{first.map(link)}<button onClick={() => setMore(true)} aria-current={own || others.includes(page!) ? 'page' : undefined}><LayoutGrid size={20} aria-hidden /><span>{t('Menu')}</span></button></nav>
      </div>
      {more && <Modal title={t('Menu')} onClose={() => setMore(false)}>{boot.shops.length > 1 && <Field label={t('Shop')}><Select value={shop} options={boot.shops} onChange={app.setShop} /></Field>}<div onClick={(e) => { if ((e.target as Element).closest('a')) setMore(false); }}><nav className="more-list">{others.map(link)}</nav><div className="account">{account}</div></div></Modal>}
      {showWaiting && <Modal title={t('Sales waiting to be sent')} onClose={() => setShowWaiting(false)}>
        <p>{t('They are saved on this device and are sent automatically when the connection returns.')}</p>
        <ul className="plain">{waiting.map((q) => <li key={q.sale.client_ref}><b>{q.total.toLocaleString('ru-RU')}</b> <small>{new Date(q.sale.offline.at).toLocaleString('ru-RU')}</small>{q.error && <p className="error">{t(q.error)}</p>}{q.user_id !== boot.user.id && <p className="error">{t('Made by another employee, who must sign in to send it.')}</p>}</li>)}</ul></Modal>}
      <div className="toasts" role="status" aria-live="polite">{toasts.map((x) => <div key={x.id} className={x.bad ? 'toast bad' : 'toast'}>{x.m}</div>)}</div>
    </Ctx.Provider>
  );
}

function Root() {
  const [s, setS] = useState<{ ready: boolean; code?: boolean; boot: Any | null } | null>(null), [online, setOnline] = useState(true), [err, setErr] = useState<string | null>(null);
  const start = useCallback(async () => {
    setErr(null);
    try {
      const st = await get('/state');
      if (!st.user) { await store('boot', null).catch(() => {}); return setS({ ready: st.ready, code: st.code, boot: null }); }
      const boot = await get('/boot'); await store('boot', boot).catch(() => {}); setS({ ready: true, boot }); setOnline(true);
    } catch (e) {
      const boot = (e as ApiError).offline ? await load<Any>('boot').catch(() => null) : null;
      if (boot) { setOnline(false); setS({ ready: true, boot }); } else setErr((e as Error).message);
    }
  }, []);
  useEffect(() => { void start(); addEventListener('signed-out', start); return () => removeEventListener('signed-out', start); }, [start]);
  if (!s) return <Loading error={err} retry={start} />;
  if (!s.boot) return <Auth ready={s.ready} code={s.code} onDone={start} />;
  return <Shell key={s.boot.user.id} boot={s.boot} reload={start} online={online} setOnline={setOnline} signOut={async () => { await post('/logout'); await store('boot', null).catch(() => {}); location.hash = ''; await start(); }} />;
}

document.documentElement.lang = lang();
createRoot(document.getElementById('root')!).render(<Root />);
if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {});
