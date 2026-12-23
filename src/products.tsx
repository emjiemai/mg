import { useMemo, useState } from 'react';
import { Archive, Banknote, Box, Boxes, ChevronDown, ChevronUp, Download, Settings, ImagePlus, ListFilter, Plus, Printer, SlidersHorizontal, Star, Trash2, X, Zap } from 'lucide-react';
import { t } from './i18n.ts';
import { dateTime, del, num, post, readPhoto, type Any, type NewPhoto } from './lib.ts';
import { Check, type Col, Chips, Confirm, Field, Loading, matches, Menu, Modal, Money, Page, Photo, ProductSearch, Qty, SearchBox, Select, Table, Tabs, Text, useAct, useApp, useCatalog, useLoad, words } from './ui.tsx';
import { ProductForm, UNITS } from './product-form.tsx';
import { printLabels } from './print.tsx';
import { download } from './xlsx.ts';
import { FIELDS } from './columns.ts';
import { Filters, passes, type Filter } from './filters.tsx';
import { BulkBar, BulkStart } from './bulk.tsx';

const kept: { filter: Filter; open: boolean } = { filter: {}, open: false };

export function Products() {
  const { boot, can, go, shop, setShop, toast } = useApp(), cat = useCatalog();
  const [q, setQ] = useState(''), [filter, setFilter] = useState<Filter>(kept.filter), [more, setMore] = useState(kept.open), [mass, setMass] = useState(false), [start, setStart] = useState(false), [show, setShow] = useState('all'), [edit, setEdit] = useState<Any | null>(null), [labels, setLabels] = useState<Any[] | null>(null), [picked, setPicked] = useState(new Set<string>());
  const cats = new Map(boot.categories.map((c: Any) => [c.id, c.name])), brands = new Map(boot.brands.map((c: Any) => [c.id, c.name])), suppliers = new Map(boot.suppliers.map((c: Any) => [c.id, c.name]));
  const low = (p: Any) => p.type === 'product' && p.qty > 0 && p.qty <= p.min_stock;
  const kinds: Record<string, (p: Any) => boolean> = { all: () => true, active: (p) => !p.archived, archived: (p) => !!p.archived, low: (p) => !p.archived && low(p), zero: (p) => !p.archived && p.type === 'product' && p.qty <= 0 };
  const [made, setMade] = useState(''), isMade = (p: Any) => !!made && (p.id === made || p.parent_id === made);
  const rows = useMemo(() => {
    const w = words(q), all = cat.products.filter((p) => !p.is_variative && kinds[show]!(p) && passes(p, filter) && (!w.length || matches(p, w)));
    // A product just created comes first, or it would be lost on another page of the list.
    return [...all.filter(isMade), ...all.filter((p) => !isMade(p))];
  }, [cat.products, q, filter, show, made]);
  // Choosing another shop redraws the page, so the filters are kept outside it.
  kept.open = more;
  const apply = (f: Filter, shopId: string) => { kept.filter = f; setFilter(f); if (shopId !== shop) setShop(shopId); };
  const cost = can('products.cost');
  const many = (k: string) => num(cat.products.filter((p) => !p.is_variative && kinds[k]!(p)).length);
  const [stats, setStats] = useState(() => localStorage.getItem('stats') === '1'), [off, setOff] = useState<string[]>(() => JSON.parse(localStorage.getItem('cols-off') ?? '[]'));
  const flip = () => { localStorage.setItem('stats', stats ? '' : '1'); setStats(!stats); };
  const column = (key: string, on: boolean) => { const n = on ? off.filter((k) => k !== key) : [...off, key]; localStorage.setItem('cols-off', JSON.stringify(n)); setOff(n); };
  // The figures follow the search and filters. Stock sold below zero is not counted against the rest.
  const total = (price?: 'supply' | 'retail') => rows.reduce((s, p) => s + (p.type === 'product' ? Math.max(0, p.qty) * (price ? p[price] ?? 0 : 1) : 0), 0);
  const chosen = picked.size ? cat.products.filter((p) => picked.has(p.id)) : rows;
  const excel = () => { const f = FIELDS.filter((x) => x !== 'supply' || cost); download('products', [f, ...chosen.map((p) => f.map((x) => (x === 'category' ? cats.get(p.category_id) : x === 'brand' ? brands.get(p.brand_id) : x === 'supplier' ? suppliers.get(p.supplier_id) : p[x])))]); };
  const cols: Col[] = [
    { key: 'photo', label: t('Photo'), render: (p) => <Photo id={p.photo} /> }, { key: 'name', label: t('Name'), render: (p) => <button className="link name" onClick={(e) => { e.stopPropagation(); setEdit(p); }}>{p.name}</button> },
    { key: 'sku', label: t('SKU'), wide: true, render: (p) => <span className="code">{p.sku || '—'}</span> }, { key: 'barcode', label: t('Barcode'), wide: true, render: (p) => p.barcode || '—' },
    { key: 'category_id', label: t('Category'), wide: true, render: (p) => (cats.get(p.category_id) as string) ?? '—' }, { key: 'supplier_id', label: t('Supplier'), wide: true, render: (p) => (suppliers.get(p.supplier_id) as string) ?? '—' },
    { key: 'qty', label: t('Quantity'), right: true, render: (p) => (p.type !== 'product' ? '—' : <b className={p.qty <= p.min_stock ? 'neg' : ''}>{num(p.qty)}</b>) }, ...(boot.all_shops.length > 1 ? [{ key: 'qty_all', label: t('All shops'), right: true, wide: true, render: (p: Any) => (p.type !== 'product' ? '—' : num(p.qty_all)) }] : []),
    ...(cost ? [{ key: 'supply', label: t('Supply price'), right: true, wide: true, render: (p: Any) => num(p.supply) }] : []), { key: 'retail', label: t('Price'), right: true, render: (p) => <b>{num(p.retail)}</b> }];
  return <Page title={t('Catalog')} actions={<>
    <button className="btn flat" aria-expanded={stats} onClick={flip}>{stats ? <ChevronUp size={18} aria-hidden /> : <ChevronDown size={18} aria-hidden />}{t(stats ? 'Hide statistics' : 'Show statistics')}</button>
    <button className="btn square" aria-pressed={show === 'archived'} aria-label={t('Inactive')} title={t('Inactive')} onClick={() => setShow(show === 'archived' ? 'all' : 'archived')}><Archive size={18} aria-hidden /></button>
    <button className="btn square" aria-label={t('Manage catalog')} title={t('Manage catalog')} onClick={() => go('products/manage')}><SlidersHorizontal size={18} aria-hidden /></button></>}>
    {stats && <dl className="tiles">{([[Boxes, 'Items', num(rows.length), 'pcs'], [Box, 'Units in stock', num(total()), 'units'], ...(cost ? [[Banknote, 'Total at supply price', short(total('supply')), 'UZS']] : []), [Banknote, 'Total at sale price', short(total('retail')), 'UZS']] as [any, string, string, string][]).map(([Icon, label, v, unit]) => <div key={label}><Icon size={20} aria-hidden /><dt>{t(label)}</dt><dd>{v} <small>{t(unit)}</small></dd></div>)}</dl>}
    <div className="chips counts" role="group" aria-label={t('Show')}>{([['all', 'All'], ['active', 'Active'], ['archived', 'Inactive'], ['low', 'Running low'], ['zero', 'Out of stock']] as const).map(([k, l]) => <button key={k} aria-pressed={show === k} onClick={() => setShow(k)}>{t(l)} ({many(k)})</button>)}</div>
    <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Name, SKU or barcode')} />
      <button className="btn" aria-expanded={more} onClick={() => setMore(!more)}><ListFilter size={18} aria-hidden />{t('Filters')}{more ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}</button>
      <button className="btn" onClick={() => setStart(true)}><Zap size={18} aria-hidden />{t('Actions')}{picked.size ? ` (${picked.size})` : ''}</button>
      {can('products.edit') && <button className="btn primary" onClick={() => setEdit({ type: 'product', unit: 'pcs' })}><Plus size={18} aria-hidden />{t('Create')}</button>}</div>
    {more && <Filters value={filter} units={UNITS} onApply={apply} />}
    {(mass || picked.size > 0) && <BulkBar chosen={picked.size ? chosen : []} onTags={() => setLabels(chosen)} onExcel={excel} onDone={cat.reload} onClose={() => { setMass(false); setPicked(new Set()); }} />}
    {!cat.ready ? <Loading error={cat.error} retry={cat.reload} /> : <Table rows={rows} picked={picked} onPick={setPicked} onDownload={excel} corner={<Menu stay label="" title={t('Table columns')} icon={<Settings size={16} aria-hidden />}>{cols.filter((c) => c.key !== 'name').map((c) => <Check key={c.key} label={c.label} value={!off.includes(c.key)} onChange={(v) => column(c.key, v)} />)}</Menu>} onRow={(p) => setEdit(p)} empty={cat.products.length ? t('Nothing found') : t('There are no products yet. Add one, or import a file.')} cols={cols.filter((c) => !off.includes(c.key))} />}
    {edit && <ProductForm initial={edit} products={cat.products} onClose={() => setEdit(null)} onSaved={async (id) => { if (!edit.id) { setMade(id); setQ(''); setShow('all'); apply({}, shop); } setEdit(null); await cat.reload(); }} onChanged={cat.reload} />}
    {start && <BulkStart products={cat.products.filter((p) => !p.is_variative)} onClose={() => setStart(false)} onSelect={() => { setStart(false); setMass(true); }} onPicked={(ids, missed) => { setStart(false); setMass(true); setPicked(ids); if (missed) toast(`${t('Not found in the catalog')}: ${missed}`, true); }} />}
    {labels && <Labels products={cat.products} initial={labels} onClose={() => setLabels(null)} />}
  </Page>;
}

/** Large sums in words, so they fit on a card: 27.2 bn. */
const short = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} ${t('bn')}` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} ${t('mln')}` : num(Math.round(n)));

/** Edits a short list of names: categories, brands, payment types and so on. */
export function NameList({ list, rows, tree, extra, account }: { list: string; rows: Any[]; tree?: boolean; extra?: Any; account?: boolean }) {
  const { reload, boot } = useApp(), { act, busy } = useAct(), [edit, setEdit] = useState<Any | null>(null), [kill, setKill] = useState<Any | null>(null);
  const names = new Map(rows.map((r) => [r.id, r.name]));
  return <><button className="btn" onClick={() => setEdit({ ...extra })}><Plus size={16} aria-hidden />{t('Add')}</button>
    <Table rows={rows} empty={t('Nothing here yet')} onRow={setEdit} cols={[{ key: 'name', label: t('Name'), render: (r) => t(r.name) }, ...(tree ? [{ key: 'parent_id', label: t('Inside'), render: (r: Any) => names.get(r.parent_id) ?? '—' }] : []), ...(account ? [{ key: 'sap_account', label: t('SAP account'), render: (r: Any) => { const own = boot.all_shops.filter((s: Any) => r.shop_accounts?.[s.id]); return own.length ? own.map((s: Any) => <div key={s.id}>{s.name}: {r.shop_accounts[s.id]}</div>) : r.manual ? t('Not sent to SAP') : r.sap_account || '—'; } }] : []), { key: 'x', label: '', right: true, render: (r) => <button className="icon" aria-label={`${t('Delete')}: ${r.name}`} onClick={(e) => { e.stopPropagation(); setKill(r); }}><Trash2 size={18} /></button> }]} />
    {edit && <Modal title={edit.id ? t('Edit') : t('Add')} onClose={() => setEdit(null)} footer={<button className="btn primary" disabled={busy} onClick={() => act(async () => { await post(`/lists/${list}`, edit); await reload(); setEdit(null); }, 'Saved')}>{t('Save')}</button>}><Field label={t('Name')}><Text autoFocus value={edit.name} onChange={(name) => setEdit({ ...edit, name })} /></Field>{tree && <Field label={t('Inside')}><Select value={edit.parent_id} onChange={(parent_id) => setEdit({ ...edit, parent_id })} options={rows.filter((r) => r.id !== edit.id) as any} empty={t('Top level')} /></Field>}{account && !edit.manual && <Field label={t('SAP account')} hint={t('Money paid this way goes to this account in SAP')}><Text inputMode="numeric" value={edit.sap_account ?? ''} onChange={(v) => setEdit({ ...edit, sap_account: v.trim() })} /></Field>}{account && !!edit.is_cash && boot.all_shops.map((s: Any) => <Field key={s.id} label={`${t('SAP account')}: ${s.name}`}><Text inputMode="numeric" value={edit.shop_accounts?.[s.id] ?? ''} onChange={(v) => setEdit({ ...edit, shop_accounts: { ...edit.shop_accounts, [s.id]: v.trim() } })} /></Field>)}</Modal>}
    {kill && <Confirm text={`${t('Delete')} “${t(kill.name)}”?`} yes={t('Delete')} onClose={() => setKill(null)} onYes={() => act(async () => { await del(`/lists/${list}/${kill.id}`); await reload(); }, 'Deleted')} />}</>;
}

function Labels({ products, initial, onClose }: { products: Any[]; initial: Any[]; onClose: () => void }) {
  const { boot } = useApp(), [list, setList] = useState<{ p: Any; n: number | '' }[]>(() => initial.map((p) => ({ p, n: Math.max(1, Math.floor(p.qty)) }))), total = list.reduce((s, x) => s + (x.n || 0), 0);
  return <Modal title={t('Price tags')} onClose={onClose} footer={<button className="btn primary" disabled={!total || total > 1000} onClick={() => printLabels(list.map((x) => ({ p: x.p, n: Math.floor(x.n || 0) })), boot.company)}><Printer size={16} aria-hidden />{t('Print')} ({total})</button>}>
    <p>{t('Labels are 58 × 40 mm.')}</p><ProductSearch autoFocus products={products} onPick={(p) => setList((l) => (l.some((x) => x.p.id === p.id) ? l.map((x) => (x.p.id === p.id ? { ...x, n: (x.n || 0) + 1 } : x)) : [...l, { p, n: Math.max(1, Math.floor(p.qty)) }]))} />
    {list.map((x) => <div className="row" key={x.p.id}><span className="grow">{x.p.name}</span><Qty divisible={false} aria-label={`${t('How many')}: ${x.p.name}`} value={x.n} onChange={(n) => setList(list.map((y) => (y === x ? { ...y, n } : y)))} /><button className="icon" aria-label={`${t('Remove')}: ${x.p.name}`} onClick={() => setList(list.filter((y) => y !== x))}><Trash2 size={18} /></button></div>)}
  </Modal>;
}
