import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDownWideNarrow, ChevronLeft, ChevronRight, Download, Image as ImageIcon, Plus, ScanLine, Search, X } from 'lucide-react';
import { t } from './i18n.ts';
import { ApiError, get, link, num, post, type Any } from './lib.ts';

export type App = { boot: Any; reload: () => Promise<void>; shop: string; setShop: (s: string) => void; can: (p: string) => boolean; toast: (m: string, bad?: boolean) => void; wait: (m: string | null) => void; done: (title: string, detail?: string, warn?: boolean) => void; online: boolean; go: (path: string) => void };
export const Ctx = createContext<App>(null as any);
export const useApp = () => useContext(Ctx);

/** Loads data for a screen and reloads it on demand. */
export function useLoad<T = any>(path: string | null, deps: unknown[] = []) {
  const [state, set] = useState<{ data: T | null; error: string | null }>({ data: null, error: null });
  const last = useRef(0);
  const reload = useCallback(async () => {
    const n = ++last.current;
    if (!path) return set({ data: null, error: null });
    try { const data = await get(path); if (n === last.current) set({ data, error: null }); }
    catch (e) { if (n === last.current) set((s) => ({ ...s, error: (e as Error).message })); }
  }, [path, ...deps]);
  useEffect(() => { void reload(); }, [reload]);
  return { ...state, reload };
}
/** Runs an action once at a time and shows its error. With `wait`, that text covers the screen until the server answers. */
export function useAct() {
  const { toast, wait: cover } = useApp(), [busy, setBusy] = useState(false), lock = useRef(false);
  const act = async (fn: () => Promise<unknown>, ok?: string, wait?: string) => {
    if (lock.current) return false;
    lock.current = true; setBusy(true); if (wait) cover(t(wait));
    try { await fn(); if (ok) toast(t(ok)); return true; }
    catch (e) { toast(t((e as ApiError).message), true); return false; }
    finally { lock.current = false; setBusy(false); if (wait) cover(null); }
  };
  return { act, busy };
}

export function Loading({ error, retry }: { error?: string | null; retry?: () => void }) {
  return error ? <div className="empty" role="alert"><p>{t(error)}</p>{retry && <button className="btn" onClick={retry}>{t('Try again')}</button>}</div> : <div className="empty" role="status">{t('Loading…')}</div>;
}
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;
export function Page({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return <div className="page"><header className="page-head"><h1>{title}</h1><div className="actions">{actions}</div></header>{children}</div>;
}

export function Modal({ title, onClose, children, wide, footer, center, full, action, drawer }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; drawer?: boolean; footer?: ReactNode; center?: boolean; full?: boolean; action?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), close = useRef(onClose), hid = useId();
  close.current = onClose;
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} className={`modal${wide ? ' wide' : ''}${center ? ' center' : ''}${full ? ' full' : ''}${drawer ? ' drawer' : ''}`} aria-labelledby={hid} onCancel={(e) => { e.preventDefault(); close.current(); }}>
      <header>{full && <button className="btn round" aria-label={t('Go back')} onClick={onClose}><ChevronLeft size={18} aria-hidden /></button>}<h2 id={hid}>{title}</h2>{full ? action : <button className="icon" aria-label={t('Close')} onClick={onClose}><X size={20} /></button>}</header>
      <div className="modal-body">{children}</div>
      {footer && <footer>{footer}</footer>}
    </dialog>
  );
}
export function Confirm({ text, yes, onYes, onClose }: { text: string; yes: string; onYes: () => void; onClose: () => void }) {
  return <Modal center title={t('Please confirm')} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t('Go back')}</button><button className="btn danger" onClick={() => { onClose(); onYes(); }}>{yes}</button></>}><p>{text}</p></Modal>;
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
export function Text({ value, onChange, ...p }: { value: any; onChange: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  return <input {...p} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
}
/** Whole sums, shown with spaces between thousands. */
export function Money({ value, onChange, ...p }: { value: number | '' | null; onChange: (v: number | '') => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  return <input inputMode="numeric" autoComplete="off" {...p} className={`num ${p.className ?? ''}`} value={value === '' || value == null ? '' : num(Math.round(value))} onChange={(e) => { const d = e.target.value.replace(/\D/g, '').slice(0, 13); onChange(d ? Number(d) : ''); }} />;
}
export function Qty({ value, onChange, divisible = true, ...p }: { value: number | ''; onChange: (v: number | '') => void; divisible?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText((x) => (x !== '' && Number(x.replace(',', '.')) === value ? x : String(value))); }, [value]);
  return <input inputMode="decimal" autoComplete="off" {...p} className={`num qty ${p.className ?? ''}`} value={text} onFocus={(e) => e.target.select()} onChange={(e) => {
    const s = e.target.value.replace(divisible ? /[^\d.,]/g : /\D/g, ''); setText(s);
    const n = Number(s.replace(',', '.')); if (s === '') onChange(''); else if (Number.isFinite(n)) onChange(n);
  }} />;
}
export function Select({ value, onChange, options, empty, ...p }: { value: any; onChange: (v: string) => void; options: { id: string; name: string }[]; empty?: string } & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'>) {
  return <select {...p} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>{empty !== undefined && <option value="">{empty}</option>}{options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>;
}
export const Check = ({ label, value, onChange, disabled }: { label: string; value: any; onChange: (v: boolean) => void; disabled?: boolean }) =>
  <label className="check"><input type="checkbox" checked={!!value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{label}</span></label>;
export function Tabs({ value, onChange, items }: { value: string; onChange: (v: string) => void; items: [string, string][] }) {
  return <div className="tabs" role="tablist">{items.map(([k, l]) => <button key={k} role="tab" aria-selected={k === value} onClick={() => onChange(k)}>{l}</button>)}</div>;
}
export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return <div className="search"><Search size={18} aria-hidden /><input type="search" value={value} aria-label={placeholder} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} /></div>;
}

/** Choosing a supplier, with adding a new one on the spot. */
export function SupplierField({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const { boot, reload, can } = useApp(), [d, setD] = useState<{ name: string; phone: string } | null>(null), { act, busy } = useAct();
  return <><div className="field"><span>{t('Supplier')}</span><div className="row"><Select aria-label={t('Supplier')} value={value} empty={t('Choose')} options={boot.suppliers} onChange={onChange} />{!disabled && can('stock.import') && <button type="button" className="icon add" aria-label={t('New supplier')} title={t('New supplier')} onClick={() => setD({ name: '', phone: '' })}><Plus size={18} aria-hidden /></button>}</div></div>
    {d && <Modal title={t('New supplier')} onClose={() => setD(null)} footer={<button className="btn primary" disabled={busy || !d.name.trim()} onClick={() => act(async () => { const r = await post('/lists/suppliers', { ...d, note: '' }); await reload(); onChange(r.id); setD(null); }, 'Saved')}>{t('Save')}</button>}><Field label={t('Name')}><Text autoFocus value={d.name} onChange={(name) => setD({ ...d, name })} /></Field><Field label={t('Phone')}><Text type="tel" value={d.phone} onChange={(phone) => setD({ ...d, phone })} /></Field></Modal>}</>;
}

/** Filter buttons in a row; the text can carry a count. */
export function Chips({ value, onChange, items, label }: { value: string; onChange: (v: string) => void; items: [string, string][]; label: string }) {
  return <div className="chips" role="group" aria-label={label}>{items.map(([k, l]) => <button key={k} aria-pressed={k === value} onClick={() => onChange(k)}>{l}</button>)}</div>;
}
/** One shop, or all shops together. */
export function ShopChips({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { boot } = useApp();
  return boot.shops.length > 1 ? <Chips label={t('Shop')} value={value} onChange={onChange} items={[['', t('All shops')], ...boot.shops.map((s: Any) => [s.id, s.name])] as any} /> : null;
}
/** The lines of the card shown after saving, and whether it is a full success. "Successful" is said only when SAP, if used, has the record too. */
export const outcome = (sap: Any | null | undefined): { warn: boolean; lines: string[] } =>
  !sap ? { warn: false, lines: [t('The operation was successful')] }
    : sap.status === 'skipped' ? { warn: false, lines: [t('The operation was successful'), t('Not sent to SAP. Enter it there by hand.')] }
    : sap.status === 'done' ? { warn: false, lines: [t('The operation was successful'), t('Recorded in SAP')] }
    : sap.status === 'failed' ? { warn: true, lines: [t('Saved here, but SAP did not accept it'), t(sap.error ?? '')] }
    : { warn: true, lines: [t('Saved here, but not in SAP yet. It will be sent by itself.')] };
export const Photo = ({ id }: { id?: string | null }) => <span className="photo">{id ? <img src={link(`/photos/${id}/thumb`)} alt="" loading="lazy" /> : <ImageIcon size={18} aria-hidden />}</span>;

/** Splits rows into pages. A reload with the same rows keeps the page; other rows start from the first. */
export function usePages<T extends Any>(rows: T[], first = 10, name?: string) {
  const [size, setSizeRaw] = useState(() => (name && Number(localStorage.getItem(name))) || first), [page, setPage] = useState(0), sign = `${rows.length}:${rows[0]?.id}`;
  useEffect(() => setPage(0), [sign]);
  const pages = Math.max(1, Math.ceil(rows.length / size)), at = Math.min(page, pages - 1);
  return { shown: rows.slice(at * size, (at + 1) * size), at, pages, size, setPage, setSize: (n: number) => { if (name) localStorage.setItem(name, String(n)); setSizeRaw(n); setPage(0); }, total: rows.length };
}
export function Pager({ at, pages, size, setPage, setSize, total, sizes = [10, 20, 50, 100], extra }: { at: number; pages: number; size: number; setPage: (n: number) => void; setSize: (n: number) => void; total: number; sizes?: number[]; extra?: ReactNode }) {
  if (total <= sizes[0]! && !extra) return null;
  const near = [...new Set([0, ...[-2, -1, 0, 1, 2].map((x) => Math.max(2, Math.min(pages - 3, at)) + x), pages - 1])].filter((x) => x >= 0 && x < pages).sort((a, b) => a - b);
  return <div className="pager"><nav aria-label={t('Pages')}>
    <button type="button" aria-label={t('Previous page')} disabled={!at} onClick={() => setPage(at - 1)}><ChevronLeft size={16} aria-hidden /></button>
    {near.flatMap((x, i) => [...(i && x - near[i - 1]! > 1 ? [<span key={`g${x}`} className="gap">…</span>] : []), <button type="button" key={x} aria-current={x === at ? 'page' : undefined} onClick={() => setPage(x)}>{x + 1}</button>])}
    <button type="button" aria-label={t('Next page')} disabled={at >= pages - 1} onClick={() => setPage(at + 1)}><ChevronRight size={16} aria-hidden /></button></nav>
    <div>{extra}<label className="per"><ArrowDownWideNarrow size={16} aria-hidden /><select aria-label={t('Rows per page')} value={size} onChange={(e) => setSize(Number(e.target.value))}>{sizes.map((n) => <option key={n} value={n}>{t('Show')}: {n}</option>)}</select></label></div></div>;
}

/** wide: the column is left out on a phone. */
export type Col = { key: string; label: string; right?: boolean; wide?: boolean; render?: (r: Any) => ReactNode; main?: boolean };
export function Table({ cols, rows, onRow, empty, foot, picked, onPick, corner, onDownload }: { onDownload?: () => void; corner?: ReactNode; picked?: Set<string>; onPick?: (s: Set<string>) => void; cols: Col[]; rows: Any[]; onRow?: (r: Any) => void; empty: string; foot?: Any }) {
  const pages = usePages(rows, 10, 'rows');
  if (!rows.length) return <Empty>{empty}</Empty>;
  const cls = (c: Col) => `${c.right ? 'r' : ''} ${c.wide ? 'wide-col' : ''}`;
  const tick = (ids: string[], on: boolean) => { const n = new Set(picked); for (const i of ids) if (on) n.add(i); else n.delete(i); onPick!(n); };
  const cell = (c: Col, r: Any) => (c.render ? c.render(r) : r[c.key] ?? '—');
  return (<div className="table-box">
    <div className="table-wrap" tabIndex={0} role="region" aria-label={t('Table')}><table>
      <thead><tr>{onPick && <th className="tick"><input type="checkbox" aria-label={t('All')} checked={rows.every((r) => picked!.has(r.id))} onChange={(e) => tick(rows.map((r) => r.id), e.target.checked)} /></th>}{cols.map((c) => <th key={c.key} className={cls(c)}>{c.label}</th>)}{corner && <th className="r">{corner}</th>}</tr></thead>
      <tbody>{pages.shown.map((r, i) => <tr key={r.id ?? i} className={onRow ? 'click' : ''} onClick={onRow && (() => onRow(r))}>{onPick && <td className="tick" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={r.name} checked={picked!.has(r.id)} onChange={(e) => tick([r.id], e.target.checked)} /></td>}{cols.map((c, j) => <td key={c.key} className={cls(c)}>{onRow && j === 0 ? <button className="link" onClick={(e) => { e.stopPropagation(); onRow(r); }}>{cell(c, r)}</button> : cell(c, r)}</td>)}{corner && <td />}</tr>)}</tbody>
      {foot && <tfoot><tr>{cols.map((c, i) => <td key={c.key} className={cls(c)}>{i === 0 ? t('Total') : foot[c.key] === undefined ? '' : c.render ? c.render(foot) : num(foot[c.key])}</td>)}</tr></tfoot>}
    </table></div><Pager {...pages} extra={onDownload && <button type="button" className="btn" onClick={onDownload}><Download size={16} aria-hidden />{t('Download')}</button>} /></div>
  );
}

export const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);
export const matches = (p: Any, w: string[]) => { const h = `${p.name} ${p.sku} ${p.barcode}`.toLowerCase(); return w.every((x) => h.includes(x)); };

/** Search or scan a product. Enter adds an exact barcode straight away. */
export function ProductSearch({ products, onPick, autoFocus, filter }: { products: Any[]; onPick: (p: Any) => void; autoFocus?: boolean; filter?: (p: Any) => boolean }) {
  const [s, setS] = useState(''), { toast } = useApp(), [scan, setScan] = useState(false);
  const pool = useMemo(() => products.filter((p) => !p.is_variative && !p.archived && (!filter || filter(p))), [products, filter]);
  const hits = useMemo(() => (s.trim() ? pool.filter((p) => matches(p, words(s))).slice(0, 8) : []), [s, pool]);
  const byCode = (code: string) => { const p = pool.find((x) => x.barcode === code.trim()); if (p) { onPick(p); setS(''); } return !!p; };
  return (
    <div className="picker">
      <div className="search"><Search size={18} aria-hidden /><input autoFocus={autoFocus} type="search" value={s} placeholder={t('Name, SKU or barcode')} aria-label={t('Name, SKU or barcode')} onChange={(e) => setS(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!byCode(s)) { if (hits.length === 1) { onPick(hits[0]); setS(''); } else if (s.trim() && !hits.length) toast(t('Nothing found'), true); } } }} />
        <ScanButton onClick={() => setScan(true)} /></div>
      {hits.length > 0 && <ul className="hits">{hits.map((p) => <li key={p.id}><button onClick={() => { onPick(p); setS(''); }}><span>{p.name}<small>{p.barcode}</small></span><b>{num(p.qty)} {t(p.unit)}</b></button></li>)}</ul>}
      {scan && <Scanner onClose={() => setScan(false)} onCode={(c) => { setScan(false); if (!byCode(c)) toast(`${t('Nothing found')}: ${c}`, true); }} />}
    </div>
  );
}
const canScan = () => 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
export const ScanButton = ({ onClick }: { onClick: () => void }) => (canScan() ? <button className="icon" type="button" aria-label={t('Scan with the camera')} onClick={onClick}><ScanLine size={20} /></button> : null);
export function Scanner({ onCode, onClose }: { onCode: (c: string) => void; onClose: () => void }) {
  const v = useRef<HTMLVideoElement>(null), [err, setErr] = useState(''), cb = useRef(onCode); cb.current = onCode;
  useEffect(() => {
    let stop = false, stream: MediaStream | undefined;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stop) return stream.getTracks().forEach((x) => x.stop());
        v.current!.srcObject = stream; await v.current!.play();
        const d = new (window as any).BarcodeDetector();
        while (!stop) { const r = await d.detect(v.current!).catch(() => []); if (r[0] && !stop) return cb.current(r[0].rawValue); await new Promise((x) => setTimeout(x, 150)); }
      } catch { if (!stop) setErr('The camera is not available'); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((x) => x.stop()); };
  }, []);
  return <Modal title={t('Point the camera at the barcode')} onClose={onClose}>{err ? <p role="alert">{t(err)}</p> : <video ref={v} className="scanner" playsInline muted />}</Modal>;
}
export function useCatalog() {
  const { shop } = useApp();
  const r = useLoad(`/catalog${qsShop(shop)}`);
  return { products: (r.data?.products ?? []) as Any[], promos: r.data?.promos ?? [], error: r.error, ready: !!r.data && r.data.shop === shop, reload: r.reload };
}
const qsShop = (s: string) => `?shop=${encodeURIComponent(s)}`;
export const STATUS: Record<string, string> = { draft: 'Draft', sent: 'Sent', finished: 'Finished', cancelled: 'Cancelled', VOID: 'Cancelled sale', BY_HAND: 'SAP by hand', SALE: 'Sale', RETURN: 'Return', EXCHANGE: 'Exchange', new: 'Not sold yet', active: 'Active', used: 'Used' };
export const Badge = ({ s }: { s: string }) => <span className={`badge ${s}`}>{t(STATUS[s] ?? s)}</span>;

/** A button that opens a short list of actions. */
/** stay: the list remains open after a click, for ticking several boxes. */
export function Menu({ label, icon, children, title, stay }: { label: string; icon?: ReactNode; children: ReactNode; title?: string; stay?: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => { const h = (e: Event) => { if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false; }; addEventListener('pointerdown', h); return () => removeEventListener('pointerdown', h); }, []);
  return <details className="menu" ref={ref}><summary className="btn" aria-label={title} title={title}>{icon}{label}</summary><div onClick={() => { if (!stay) ref.current!.open = false; }}>{children}</div></details>;
}
