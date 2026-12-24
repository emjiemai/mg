import '@fontsource-variable/manrope';
import './styles.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Bell, Boxes, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, History, House, LayoutGrid, LogOut, MessageSquareWarning, ScanBarcode, Settings2, ShoppingCart, UserRound, Users, Wallet } from 'lucide-react';
import { lang, LANGS, setLang, t } from './i18n.ts';
import { ApiError, currentDivision, flush, get, load, setDivision, post, queued, store, type Any, type Queued } from './lib.ts';
import { Ctx, Field, Loading, Modal, Page, Select, Text, type App } from './ui.tsx';
import { Pos } from './pos.tsx';
import { AllSales } from './sales.tsx';
import { Products } from './products.tsx';
import { DocsPage } from './warehouse.tsx';
import { Inventory } from './inventory.tsx';
import { ManageCatalog } from './manage.tsx';
import { Dashboard, Finance } from './reports.tsx';
import { Customers } from './customers.tsx';
import { Notices } from './notices.tsx';
import { Leftovers } from './stock.tsx';
import { SapPage } from './sap.tsx';
import { CashDesk } from './kassa.tsx';
import { Account } from './account.tsx';
import { Settings } from './settings.tsx';
import { ReportProblem } from './problem.tsx';

type Sub = { path: string; label: string; any: string[]; view: (id?: string) => React.ReactNode };
type Group = { path: string; label: string; icon: any; subs: Sub[] };
const NAV: Group[] = [
  { path: 'home', label: 'Dashboard', icon: House, subs: [{ path: 'home', label: 'Dashboard', any: ['reports.view'], view: () => <Dashboard /> }] },
  { path: 'products', label: 'Products', icon: Boxes, subs: [
    { path: 'products', label: 'Catalog', any: ['products.view'], view: (id) => (id === 'manage' ? <ManageCatalog /> : <Products />) },
    { path: 'products/stock', label: 'Stock', any: ['stock.view'], view: () => <Leftovers /> },
    { path: 'products/categories', label: 'Categories', any: ['products.edit'], view: () => <ManageCatalog /> },
    { path: 'products/import', label: 'Import', any: ['stock.import'], view: () => <DocsPage key="import" types={['import']} /> },
    { path: 'products/orders', label: 'Orders', any: ['stock.import'], view: () => <DocsPage key="orders" types={['order', 'order_return']} /> },
    { path: 'products/inventory', label: 'Stocktaking', any: ['stock.count'], view: (id) => (id ? <Inventory key={id} id={id} /> : <DocsPage key="inventory" types={['stocktaking']} />) },
    { path: 'products/transfer', label: 'Transfer', any: ['stock.transfer'], view: () => <DocsPage key="transfer" types={['transfer']} /> },
  ] },
  { path: 'sales', label: 'Sales', icon: ScanBarcode, subs: [
    { path: 'sales/new', label: 'New sale', any: ['sales.sell'], view: () => <Pos /> },
    { path: 'sales/all', label: 'All sales', any: ['sales.history', 'sales.return'], view: () => <AllSales /> },
    { path: 'sales/cash', label: 'Cash operations', any: ['finance.view'], view: () => <Finance /> },
  ] },
  { path: 'customers', label: 'Customers', icon: Users, subs: [{ path: 'customers', label: 'Customers', any: ['customers.view'], view: () => <Customers /> }] },
  // 'owner' is no right of any role, so only owners get this page.
  { path: 'notifications', label: 'Notifications', icon: Bell, subs: [{ path: 'notifications', label: 'Notifications', any: ['owner'], view: () => <Notices /> }] },
  { path: 'kassa', label: 'Cash desk', icon: Wallet, subs: [{ path: 'kassa', label: 'Cash desk', any: ['sales.sell'], view: () => <CashDesk /> }] },
  { path: 'settings', label: 'Settings', icon: Settings2, subs: [{ path: 'settings', label: 'Settings', any: ['settings.manage'], view: () => <Settings /> },
    { path: 'settings/sap', label: 'SAP', any: ['owner'], view: () => <SapPage /> }] },
];
const Mark = () => <svg viewBox="40 45 600 600" className="mark" aria-hidden><g fill="#fc6902" stroke="#fc6902" strokeWidth="10" strokeLinejoin="round"><path d="M300 62 L62 200 L62 455 Q300 340 300 62 Z" /><path d="M380 62 L618 200 L618 455 Q380 340 380 62 Z" /><path d="M135 510 Q340 385 545 510 L340 628 Z" /></g></svg>;
const LangPick = () => <Select aria-label={t('Language')} value={lang()} options={LANGS} onChange={(v) => { setLang(v); location.reload(); }} />;

function Auth({ ready, code, onDone }: { ready: boolean; code?: boolean; onDone: () => void }) {
  const [d, setD] = useState<Any>({ company: '', shop: '', name: '', login: '', password: '', code: '' }), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const f = (k: string, label: string, p: any = {}) => <Field label={t(label)} hint={p.hint}><Text required value={d[k]} onChange={(v) => setD({ ...d, [k]: v })} {...p} /></Field>;
  return (
    <main className="auth">
      <div className="auth-top"><span className="brand"><Mark />EMG pos</span><LangPick /></div>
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
  const [toasts, setToasts] = useState<{ id: number; m: string; bad?: boolean }[]>([]), [more, setMore] = useState(false), [waiting, setWaiting] = useState<Queued[]>([]), [mini, setMini] = useState(() => localStorage.getItem('mini') === '1'), [top, setTop] = useState(false), [showWaiting, setShowWaiting] = useState(false), [problem, setProblem] = useState(false), n = useRef(0);
  const can = useCallback((p: string) => boot.user.is_owner || boot.user.permissions.includes(p), [boot]);
  // An open form is drawn above the whole page. Showing the messages again puts them above the form.
  const toastBox = useRef<HTMLDivElement>(null);
  useEffect(() => { const b = toastBox.current; if (!b) return; if (b.matches(':popover-open')) b.hidePopover(); if (toasts.length) b.showPopover(); }, [toasts]);
  // While something is being saved, nothing behind this can be pressed. The success card lets the cashier go on at once.
  const waitBox = useRef<HTMLDialogElement>(null), doneBox = useRef<HTMLDivElement>(null), [waitText, setWaitText] = useState(''), [okay, setOkay] = useState<{ id: number; title: string; detail?: string; warn?: boolean } | null>(null);
  const wait = useCallback((m: string | null) => { const d = waitBox.current; if (m) setWaitText(m); if (m && d && !d.open) d.showModal(); else if (!m) d?.close(); }, []);
  const done = useCallback((title: string, detail?: string, warn?: boolean) => { wait(null); setOkay({ id: Date.now(), title, detail, warn }); }, [wait]);
  useEffect(() => { const b = doneBox.current; if (!okay || !b) return; b.showPopover(); const id = setTimeout(() => setOkay(null), okay.warn ? 7000 : 2800); return () => { clearTimeout(id); if (b.matches(':popover-open')) b.hidePopover(); }; }, [okay]);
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
      // On a shared device, the unsent sales of the other division are not shown to those who work in this one.
      const list = (await queued().catch(() => [])).filter((q) => boot.user.is_owner || (q.division ?? 'garmin') === (boot.division ?? 'garmin')); if (live) setWaiting(list);
    };
    void tick(); const i = setInterval(tick, 10_000); addEventListener('online', tick); addEventListener('sale-queued', tick);
    return () => { live = false; clearInterval(i); removeEventListener('online', tick); removeEventListener('sale-queued', tick); };
  }, [boot.user.id]);

  // Owners are told about new transfers: a number in the menu, and a message when it grows.
  const [unread, setUnread] = useState(0), known = useRef<number | null>(null), isOwner = !!boot.user.is_owner;
  useEffect(() => {
    if (!isOwner) return;
    const look = () => get('/notices/count').then(({ unread: n }) => {
      if (n > (known.current ?? 0)) toast(`${t('New notifications')}: ${n}`);
      known.current = n; setUnread(n);
    }).catch(() => {});
    void look(); const i = setInterval(look, 15_000); addEventListener('notices-seen', look);
    return () => { clearInterval(i); removeEventListener('notices-seen', look); };
  }, [isOwner, toast]);
  const bell = (path: string) => path === 'notifications' && unread > 0 && <b className="count">{unread}</b>;

  const groups = NAV.map((g) => ({ ...g, subs: g.subs.filter((x) => x.any.some(can)) })).filter((g) => g.subs.length), subs = groups.flatMap((g) => g.subs);
  const parts = path.split('/'), own = parts[0] === 'account';
  // The longest address wins: products/import is its own page, not the catalog.
  const page = own ? undefined : subs.find((x) => x.path === `${parts[0]}/${parts[1]}`) ?? subs.find((x) => x.path === parts[0]) ?? groups.find((g) => g.path === parts[0])?.subs[0] ?? subs[0];
  const group = groups.find((g) => g.subs.includes(page!)), sub = group && group.subs.length > 1 && !top ? group : null;
  const id = page && path.startsWith(`${page.path}/`) ? path.slice(page.path.length + 1) : undefined;
  // On a phone the bottom bar holds the three everyday pages; the rest are in the menu.
  const everyday = ([['home', 'Dashboard', House], ['products', 'Catalog', Boxes], ['sales/new', 'New sale', ShoppingCart], ['sales/all', 'All sales', History]] as const).filter(([p]) => subs.some((x) => x.path === p));
  const app: App = useMemo(() => ({ boot, reload, shop, setShop: (s) => { localStorage.setItem('shop', s); setShopRaw(s); }, can, toast, wait, done, online, go }), [boot, reload, shop, can, toast, wait, done, online, go]);
  const tab = (x: Sub) => <a key={x.path} href={`#/${x.path}`} aria-current={x === page ? 'page' : undefined} onClick={() => setTop(false)}><span>{t(x.label)}</span>{bell(x.path)}</a>;
  const leave = () => void signOut().catch((e) => toast(t(e.message), true));
  // An owner switches here; everyone else only sees where they work. The page starts again, so nothing of the other division stays on it.
  const divs: { id: string; name: string }[] = boot.divisions ?? [], swap = (d: string) => { if (d !== boot.division) { setDivision(d); location.reload(); } };
  const divPick = divs.length > 1 ? <Select className="shop division" aria-label={t('Division')} value={boot.division} options={divs} onChange={swap} /> : divs[0] ? <p className="division-name">{divs[0].name}</p> : null;
  const account = <><div className="who"><b>{boot.user.name}</b><small>{boot.company}</small></div><LangPick /><a className="btn ghost" href="#/account" aria-current={own ? 'page' : undefined}><UserRound size={18} aria-hidden />{t('My account')}</a><button className="btn ghost" onClick={() => { setMore(false); setProblem(true); }}><MessageSquareWarning size={18} aria-hidden />{t('Report to developer')}</button><button className="btn ghost" onClick={leave}><LogOut size={18} aria-hidden />{t('Sign out')}</button></>;
  const initials = boot.user.name.split(/\s+/).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase();
  const fold = () => { localStorage.setItem('mini', mini ? '' : '1'); setMini(!mini); };
  return (
    <Ctx.Provider value={app}>
      <div className={`shell${mini ? ' mini' : ''}${id ? ' focus' : ''}`}>
        <aside>
          <div className="side-head"><div className="brand"><Mark /><b>EMG pos</b></div>
            <button className="side-toggle" onClick={fold} aria-label={t('Main menu')} aria-expanded={!mini}>{mini ? <ChevronsRight size={20} aria-hidden /> : <ChevronsLeft size={20} aria-hidden />}</button></div>
          {divPick}
          {boot.shops.length > 1 && <Select className="shop" aria-label={t('Shop')} value={shop} options={boot.shops} onChange={app.setShop} />}
          <nav aria-label={t('Main menu')}>{sub
            ? <><button className="nav-back" onClick={() => setTop(true)}><ChevronLeft size={16} aria-hidden /><sub.icon size={20} aria-hidden /><span>{t(sub.label)}</span></button><div className="subnav">{sub.subs.map(tab)}</div></>
            : groups.map((g) => <a key={g.path} href={`#/${g.subs[0]!.path}`} title={t(g.label)} aria-current={g === group ? 'page' : undefined} onClick={() => setTop(false)}><g.icon size={20} aria-hidden /><span>{t(g.label)}</span>{bell(g.path)}<ChevronRight className="chev" size={17} aria-hidden /></a>)}</nav>
          <div className="side-foot">
            <LangPick />
            <div className="me-row"><a className="me" href="#/account" title={t('My account')} aria-current={own ? 'page' : undefined}><span className="avatar">{initials}</span><span><b>{boot.user.name}</b><small>{boot.company}</small></span></a>
              <button className="icon" onClick={leave} aria-label={t('Sign out')} title={t('Sign out')}><LogOut size={18} aria-hidden /></button></div>
            <button className="side-bar" onClick={() => setProblem(true)} title={t('Report to developer')}><MessageSquareWarning size={18} aria-hidden /><span>{t('Report to developer')}</span></button>
          </div>
        </aside>
        <main>
          {(!online || waiting.length > 0) && <button className={`net ${online ? '' : 'off'}`} onClick={() => setShowWaiting(true)}>{!online && t('No connection. The till keeps working.')} {waiting.length > 0 && `${t('Sales waiting to be sent')}: ${waiting.length}`}</button>}
          {own ? <div className="view"><Account /></div> : page ? <div key={`${path}-${page.path === 'sales/new' ? '' : shop}`} className="view">{page.view(id)}</div> : <div className="empty">{t('Your role has no access to any section. Ask the owner.')}</div>}
        </main>
        <nav className="bottom" aria-label={t('Main menu')}>{everyday.map(([p, label, Icon]) => <a key={p} href={`#/${p}`} aria-current={page?.path === p ? 'page' : undefined}><Icon size={20} aria-hidden /><span>{t(label)}</span></a>)}<button onClick={() => setMore(true)}><LayoutGrid size={20} aria-hidden /><span>{t('Menu')}</span>{bell('notifications')}</button></nav>
      </div>
      {more && <Modal title={t('Menu')} onClose={() => setMore(false)}>{divs.length > 1 ? <Field label={t('Division')}>{divPick}</Field> : divPick}{boot.shops.length > 1 && <Field label={t('Shop')}><Select value={shop} options={boot.shops} onChange={app.setShop} /></Field>}<div onClick={(e) => { if ((e.target as Element).closest('a')) setMore(false); }}>{groups.map((g) => <nav key={g.path} className="more-list"><h3>{t(g.label)}</h3>{g.subs.map(tab)}</nav>)}<div className="account">{account}</div></div></Modal>}
      {problem && <ReportProblem onClose={() => setProblem(false)} />}
      {showWaiting && <Modal title={t('Sales waiting to be sent')} onClose={() => setShowWaiting(false)}>
        <p>{t('They are saved on this device and are sent automatically when the connection returns.')}</p>
        <ul className="plain">{waiting.map((q) => <li key={q.sale.client_ref}><b>{q.total.toLocaleString('ru-RU')}</b> <small>{new Date(q.sale.offline.at).toLocaleString('ru-RU')}</small>{q.error && <p className="error">{t(q.error)}</p>}{q.user_id !== boot.user.id && <p className="error">{t('Made by another employee, who must sign in to send it.')}</p>}</li>)}</ul></Modal>}
      <dialog className="working" ref={waitBox} aria-labelledby="wait-text" onCancel={(e) => e.preventDefault()} onKeyDown={(e) => { if (e.key === 'Escape') e.preventDefault(); }}><i className="spinner" aria-hidden /><b id="wait-text">{waitText}</b><span>{t('Please wait. There is no need to press again.')}</span></dialog>
      <div className="done" ref={doneBox} popover="manual" role="status">{okay && <div key={okay.id} className={okay.warn ? 'unsure' : ''}><svg viewBox="0 0 64 64" aria-hidden><circle cx="32" cy="32" r="28" /><path d={okay.warn ? 'M32 18 L32 35 M32 45 L32 45.5' : 'M20 33 L29 42 L45 24'} /></svg><b>{okay.title}</b>{okay.detail && <span>{okay.detail}</span>}</div>}</div>
      <div className="toasts" ref={toastBox} popover="manual" role="status" aria-live="polite">{toasts.map((x) => <div key={x.id} className={x.bad ? 'toast bad' : 'toast'}>{x.m}</div>)}</div>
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
      // Another person may have used this device in the other division.
      if (st.divisions?.length && !st.divisions.includes(currentDivision())) setDivision(st.divisions[0]);
      const boot = await get('/boot'); await store('boot', boot).catch(() => {}); setS({ ready: true, boot }); setOnline(true);
    } catch (e) {
      const boot = (e as ApiError).offline ? await load<Any>('boot').catch(() => null) : null;
      if (boot) { if (boot.division) setDivision(boot.division); setOnline(false); setS({ ready: true, boot }); } else setErr((e as Error).message);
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
