import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, FileSpreadsheet, ListFilter, PencilLine, Plus, Trash2 } from 'lucide-react';
import { t } from './i18n.ts';
import { dateTime, get, load, localDay, num, post, q3, store, type Any } from './lib.ts';
import { STATUS, Badge, Check, Chips, Confirm, Field, Loading, Modal, Money, Page, ProductSearch, Qty, SearchBox, Select, Table, Tabs, Text, useAct, useApp, useCatalog, useLoad, words, SupplierField } from './ui.tsx';
import { FileDrawer, TransferFile } from './import.tsx';
import { download } from './xlsx.ts';
import { lotText, NumbersButton, type Lot } from './numbers.tsx';

const TYPES: [string, string, string, string][] = [
  // type, page title, permission, button that completes a draft
  ['import', 'Import', 'stock.import', 'Receive into stock'], ['order', 'Orders', 'stock.import', 'Send the order'], ['order_return', 'Order returns', 'stock.import', 'Return to the supplier'],
  ['transfer', 'Transfer', 'stock.transfer', 'Send the goods'], ['writeoff', 'Write-off', 'stock.writeoff', 'Write off'], ['stocktaking', 'Stocktaking', 'stock.count', 'Finish the count'], ['repricing', 'Repricing', 'stock.reprice', 'Apply the prices'],
];
const NEW: Record<string, string> = { import: 'New import', order: 'New order', order_return: 'New return', transfer: 'New transfer', writeoff: 'New write-off', stocktaking: 'New stocktaking', repricing: 'New repricing' };
/** A document has no name of its own: the comment, or its kind and time. */
export const docName = (d: Any) => d.comment || `${t(TYPES.find((x) => x[0] === d.type)![1])} ${dateTime(d.created_at ?? new Date().toISOString())}`;

type DocFilter = { status?: string; shop_id?: string; to_shop_id?: string; supplier_id?: string } & Record<`${'created_at' | 'sent_at' | 'finished_at'}${'From' | 'To'}`, string | undefined>;
const DATES = ['created_at', 'sent_at', 'finished_at'] as const;
const fits = (d: Any, f: Partial<DocFilter>) => (['status', 'shop_id', 'to_shop_id', 'supplier_id'] as const).every((k) => !f[k] || d[k] === f[k])
  && DATES.every((k) => { const a = f[`${k}From`], b = f[`${k}To`]; if (!a && !b) return true; const x = d[k] && localDay(Date.parse(d[k])); return !!x && (!a || x >= a) && (!b || x <= b); });

const TOTALS = [['ordered', 'Ordered'], ['received', 'Received'], ['coming', 'On the way']] as const;

/** Quantities per product across all orders, with Garmin preselected when it is one of the suppliers. */
function OrderTotals({ kind }: { kind: 'ordered' | 'received' | 'coming' }) {
  const { boot } = useApp(), { data, error, reload } = useLoad<Any[]>('/order-totals'), [supplier, setSupplier] = useState<string>(() => boot.suppliers.find((s: Any) => /garmin/i.test(s.name))?.id ?? ''), [q, setQ] = useState('');
  const w = words(q), rows = (data ?? []).filter((r) => r[kind] > 0 && (!supplier || r.supplier_id === supplier) && w.every((x) => r.name.toLowerCase().includes(x)));
  const label = t(TOTALS.find((x) => x[0] === kind)![1]);
  return <>
    <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Search the table')} />
      <Select aria-label={t('Supplier')} value={supplier} empty={t('All suppliers')} options={boot.suppliers} onChange={setSupplier} /></div>
    {!data ? <Loading error={error} retry={reload} /> : <Table key={`${supplier} ${q}`} rows={rows} empty={t('Nothing here yet')} foot={rows.length ? { [kind]: q3(rows.reduce((s, r) => s + r[kind], 0)) } : undefined}
      onDownload={rows.length ? () => download(`orders-${kind}`, [[t('Product'), t('Supplier'), label], ...rows.map((r) => [r.name, r.supplier, r[kind]])]) : undefined}
      cols={[{ key: 'name', label: t('Product') }, { key: 'supplier', label: t('Supplier') }, { key: kind, label, right: true, render: (r) => num(r[kind]) }]} />}
  </>;
}

/** The list of one kind of warehouse document, or of two kinds behind a switch. */
export function DocsPage({ types }: { types: string[] }) {
  const { can, go } = useApp(), [tab, setTab] = useState(types[0]!), [open, setOpen] = useState<string | null>(null), [make, setMake] = useState<'choose' | 'file' | 'inventory' | 'transfer' | null>(null), [q, setQ] = useState(''), [more, setMore] = useState(false), [filter, setFilter] = useState<Partial<DocFilter>>({}), [first, setFirst] = useState<Any>({});
  const [total, setTotal] = useState<(typeof TOTALS)[number][0] | ''>('');
  const type = TYPES.find((x) => x[0] === tab)!, docs = useLoad<Any[]>(`/documents?type=${tab}`);
  const w = words(q), rows = (docs.data ?? []).filter((d) => d.type === tab && fits(d, filter) && w.every((x) => `${d.number} ${docName(d)} ${d.shop} ${d.to_shop ?? ''} ${d.supplier ?? ''}`.toLowerCase().includes(x)));
  const start = () => (tab === 'stocktaking' ? setMake('inventory') : tab === 'import' || tab === 'order' ? setMake('choose') : tab === 'transfer' ? setMake('transfer') : setOpen('new'));
  const row = (d: Any) => (tab === 'stocktaking' ? go(`products/inventory/${d.id}`) : setOpen(d.id));
  const save = () => download(tab, [['ID', t('Name'), t(tab === 'transfer' ? 'From shop' : 'Shop'), t('To shop'), t('Supplier'), t('Quantity'), t('Sum'), t('Status'), t('Created by'), t('Created')], ...rows.map((d) => [d.number, docName(d), d.shop, d.to_shop ?? '', d.supplier ?? '', d.units, Math.round(d.amount), t(STATUS[d.status]!), d.user, dateTime(d.created_at)])]);
  const units = (d: Any) => <span className="pair"><span>{num(d.ordered)}</span>{d.status === 'finished' && <span className="pos-n">✓ {num(d.received || d.ordered)}</span>}</span>;
  return <Page title={t(types.length > 1 ? TYPES.find((x) => x[0] === types[0])![1] : type[1])}>
    {types.length > 1 && <div className="row wrap"><Tabs value={total ? '' : tab} onChange={(v) => { setTotal(''); setTab(v); }} items={[['order', t('Order list')], ['order_return', t('Order returns')]]} />
      <Tabs value={total} onChange={(v) => setTotal(v as typeof total)} items={TOTALS.map(([v, l]) => [v, t(l)] as [string, string])} /></div>}
    {total ? <OrderTotals key={total} kind={total} /> : <>
    <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('ID, name, shop')} />
      <button className="btn" aria-expanded={more} onClick={() => setMore(!more)}><ListFilter size={18} aria-hidden />{t('Filters')}{more ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}</button>
      {can(type[2]) && <button className="btn primary" onClick={start}><Plus size={18} aria-hidden />{t(NEW[tab]!)}</button>}</div>
    {more && <DocFilters key={tab} type={tab} value={filter} onApply={setFilter} />}
    {!docs.data ? <Loading error={docs.error} retry={docs.reload} /> : <Table rows={rows} empty={t(docs.data.length ? 'Nothing found' : 'No documents yet')} onRow={row} onDownload={rows.length ? save : undefined} cols={[
      { key: 'number', label: 'ID', render: (d) => d.number }, { key: 'name', label: t('Name'), render: (d) => <button className="link name" onClick={(e) => { e.stopPropagation(); row(d); }}>{docName(d)}</button> },
      ...(tab === 'transfer' ? [{ key: 'shop', label: t('From shop') }, { key: 'to_shop', label: t('To shop') }] : [...(['import', 'order', 'order_return'].includes(tab) ? [{ key: 'supplier', label: t('Supplier'), render: (d: Any) => d.supplier ?? '—' }] : []), { key: 'shop', label: t('Shop') }]),
      ...(tab === 'writeoff' ? [{ key: 'reason', label: t('Reason') }] : []),
      { key: 'units', label: t(tab === 'repricing' ? 'Products' : 'Quantity'), right: true, render: (d) => (tab === 'repricing' ? d.lines : tab === 'order' || tab === 'transfer' ? units(d) : num(d.units)) },
      ...(tab === 'stocktaking' ? [{ key: 'diff', label: t('Difference'), right: true, render: (d: Any) => <span className="pair"><span className="pos-n">+{num(d.surplus)}</span><span className="neg">−{num(d.shortage)}</span></span> }, { key: 'diff_amount', label: t('Difference sum'), right: true, render: (d: Any) => num(Math.round(d.diff_amount)) }] : tab === 'repricing' ? [] : [{ key: 'amount', label: t('Sum'), right: true, render: (d: Any) => num(Math.round(d.amount)) }]),
      { key: 'status', label: t('Status'), render: (d) => <Badge s={d.status} /> }, { key: 'user', label: t('Created by'), wide: true }]} />}
    </>}
    {open && <Doc key={open} id={open} type={type} first={first} onClose={() => { setOpen(null); setFirst({}); void docs.reload(); }} />}
    {make === 'choose' && <Modal title={t(NEW[tab]!)} onClose={() => setMake(null)}><div className="choices">
      <button onClick={() => { setMake(null); setOpen('new'); }}><PencilLine size={22} aria-hidden /><b>{t('Manually')}</b><small>{t('Search or scan products one by one')}</small></button>
      {can('products.edit') && <button onClick={() => setMake('file')}><FileSpreadsheet size={22} aria-hidden /><b>{t('From a file')}</b><small>XLSX, CSV</small></button>}</div></Modal>}
    {make === 'file' && <FileDrawer mode={tab as 'import' | 'order'} onClose={() => setMake(null)} onDone={async () => { await docs.reload(); }} />}
    {make === 'transfer' && <NewTransfer onClose={() => setMake(null)} onManual={(x) => { setFirst(x); setMake(null); setOpen('new'); }} onReady={async (id) => { setMake(null); await docs.reload(); setOpen(id); }} />}
    {make === 'inventory' && <NewInventory onClose={() => setMake(null)} />}
  </Page>;
}

/** Nothing changes until Apply is pressed. */
function DocFilters({ type, value, onApply }: { type: string; value: Partial<DocFilter>; onApply: (f: Partial<DocFilter>) => void }) {
  const { boot } = useApp(), [d, setD] = useState(value), set = (x: Partial<DocFilter>) => setD((o) => ({ ...o, ...x })), two = type === 'transfer' || type === 'order';
  const dates = (label: string, k: (typeof DATES)[number]) => <div className="field"><span>{label}</span><div className="two-dates">{(['From', 'To'] as const).map((e) => <Text key={e} type="date" aria-label={`${label}: ${t(e === 'From' ? 'from' : 'to')}`} value={d[`${k}${e}`] ?? ''} onChange={(v) => set({ [`${k}${e}`]: v })} />)}</div></div>;
  return <form className="filter-panel" onSubmit={(e) => { e.preventDefault(); onApply(d); }}>
    {two ? dates(t('Sent date'), 'sent_at') : dates(t('Created'), 'created_at')}{dates(t(two ? 'Received date' : 'Finished'), 'finished_at')}
    <Field label={t('Status')}><Select value={d.status} onChange={(status) => set({ status })} empty={t('Choose')} options={['draft', ...(two ? ['sent'] : []), 'finished', 'cancelled'].map((id) => ({ id, name: t(STATUS[id]!) }))} /></Field>
    <Field label={t(type === 'transfer' ? 'From shop' : 'Shop')}><Select value={d.shop_id} onChange={(shop_id) => set({ shop_id })} empty={t('Choose')} options={boot.all_shops} /></Field>
    {type === 'transfer' && <Field label={t('To shop')}><Select value={d.to_shop_id} onChange={(to_shop_id) => set({ to_shop_id })} empty={t('Choose')} options={boot.all_shops} /></Field>}
    {['import', 'order', 'order_return'].includes(type) && <Field label={t('Supplier')}><Select value={d.supplier_id} onChange={(supplier_id) => set({ supplier_id })} empty={t('Choose')} options={boot.suppliers} /></Field>}
    <div className="filter-foot"><button type="button" className="btn" onClick={() => { setD({}); onApply({}); }}>{t('Reset filters')}</button><button className="btn primary">{t('Apply filters')}</button></div>
  </form>;
}

function NewTransfer({ onClose, onManual, onReady }: { onClose: () => void; onManual: (first: Any) => void; onReady: (id: string) => Promise<void> }) {
  const { boot, shop } = useApp(), [name, setName] = useState(`${t('Transfer')} ${dateTime(new Date().toISOString())}`), [file, setFile] = useState(''), [from, setFrom] = useState(shop), others = boot.all_shops.filter((s: Any) => s.id !== from), [to, setTo] = useState(others.length === 1 ? others[0].id : ''), [step, setStep] = useState(1);
  const first = { shop_id: from, to_shop_id: to, comment: name.trim() };
  if (step === 2) return <TransferFile first={first} onClose={() => setStep(1)} onReady={onReady} />;
  return <Modal title={t('New transfer')} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t('Cancel')}</button><button className="btn primary" disabled={!to || to === from || !name.trim()} onClick={() => (file ? setStep(2) : onManual(first))}>{t('Continue')}</button></>}><div className="duo">
    <Field label={t('Name')}><Text value={name} onChange={setName} /></Field>
    <div className="field"><span>{t('Transfer from a file')}</span><Tabs value={file} onChange={setFile} items={[['1', t('Yes')], ['', t('No')]]} /></div>
    <Field label={t('From shop')}><Select value={from} onChange={(v) => { setFrom(v); if (v === to) setTo(''); }} options={boot.shops} /></Field>
    <Field label={t('To shop')}><Select value={to} onChange={setTo} empty={t('Choose')} options={others} /></Field></div></Modal>;
}

function NewInventory({ onClose }: { onClose: () => void }) {
  const { boot, shop, go } = useApp(), { act, busy } = useAct(), [name, setName] = useState(`${t('Stocktaking')} ${dateTime(new Date().toISOString())}`), [at, setAt] = useState(shop), [full, setFull] = useState('1');
  return <Modal title={t('New stocktaking')} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t('Cancel')}</button><button className="btn primary" disabled={busy || !name.trim()} onClick={() => act(async () => { const r = await post('/documents', { type: 'stocktaking', shop_id: at, comment: name.trim(), full_count: full === '1' ? 1 : 0, items: [] }); go(`products/inventory/${r.id}`); })}>{t('Start')}</button></>}>
    <Field label={t('Name')}><Text value={name} onChange={setName} /></Field>
    <Field label={t('Shop')}><Select value={at} onChange={setAt} options={boot.shops} /></Field>
    <div className="field"><span>{t('Kind')}</span><Tabs value={full} onChange={setFull} items={[['1', t('Full')], ['0', t('Partial')]]} /></div>
    <p className="hint">{t(full === '1' ? 'Full count: anything not listed is missing' : 'Only the products you scan are checked')}</p>
  </Modal>;
}

function Doc({ id, type, onClose, first }: { first: Any; id: string; type: (typeof TYPES)[0]; onClose: () => void }) {
  const [kind, label, perm, go] = type, { boot, shop, can, toast } = useApp(), cat = useCatalog(), { act, busy } = useAct();
  const [d, setD] = useState<Any | null>(id === 'new' ? { type: kind, status: 'draft', shop_id: shop, items: [], full_count: 0, ...first } : null), [err, setErr] = useState<string | null>(null), [dirty, setDirty] = useState(false), [ask, setAsk] = useState<string | null>(null), [facts, setFacts] = useState<Record<string, number | ''>>({}), [factLots, setFactLots] = useState<Record<string, Lot[]>>({}), [mode, setMode] = useState<Any>({ kind: 'percent', v: '' });
  const local = `doc:${kind}:${id === 'new' ? first.shop_id ?? shop : id}`;
  const pull = async (x: string) => { try { const r = await get(`/documents/${x}`); setD(r); setDirty(false); setFacts(Object.fromEntries(r.items.map((i: Any) => [i.product_id, i.fact_qty ?? i.qty]))); } catch (e) { setErr((e as Error).message); } };
  // Unsaved counting work stays on the device, so losing the connection or closing the tab does not lose it.
  useEffect(() => { void (async () => { if (id !== 'new') await pull(id); const saved = await load<Any>(local).catch(() => null); if (saved && (!first.to_shop_id || (saved.to_shop_id === first.to_shop_id && saved.items.length))) { setD((cur) => (!cur || cur.status === 'draft' ? saved : cur)); setDirty(true); toast(t('Unsaved changes were restored')); } })(); }, []);
  const change = (x: Any) => { const n = { ...d, ...x }; setD(n); setDirty(true); void store(local, n).catch(() => {}); };
  if (!d) return <Modal title={t(label)} onClose={onClose}><Loading error={err} /></Modal>;
  const draft = d.status === 'draft', edit = draft && can(perm), cost = can('products.cost'), two = kind === 'transfer' || kind === 'order', count = kind === 'stocktaking', price = kind === 'repricing';
  const item = (p: string, x: Any) => change({ items: d.items.map((i: Any) => (i.product_id === p ? { ...i, ...x } : i)) });
  const add = (p: Any) => {
    const has = d.items.find((i: Any) => i.product_id === p.id), k = count ? 'fact_qty' : 'qty';
    if (has) { if (!price) item(p.id, { [k]: q3((Number(has[k]) || 0) + 1) }); }
    else change({ items: [{ product_id: p.id, name: p.name, barcode: p.barcode, divisible: p.divisible, series: p.series, unit: p.unit, qty: count ? p.qty : 1, fact_qty: count ? 1 : null, supply: p.supply ?? undefined, retail: p.retail, was: p.retail }, ...d.items] });
  };
  const save = async (): Promise<string> => { const r = await post('/documents', { ...d, id: d.id, items: d.items.map((i: Any) => ({ product_id: i.product_id, qty: i.qty, fact_qty: i.fact_qty, lots: i.lots, fact_lots: i.fact_lots, supply: cost ? i.supply : undefined, retail: i.retail })) }); await store(local, null).catch(() => {}); return r.id; };
  const advance = (a: string) => act(async () => { const x = draft && dirty ? await save() : d.id ?? (await save()); await post(`/documents/${x}/${a}`, { facts: a === 'finish' && two ? facts : {}, fact_lots: a === 'finish' && two ? factLots : {} }); onClose(); }, 'Done');
  const next = two && draft ? 'send' : 'finish', here = boot.shops.map((s: Any) => s.id);
  const canFinish = kind === 'transfer' && d.status === 'sent' ? here.includes(d.to_shop_id) : here.includes(d.shop_id);
  const active = (draft || (d.status === 'sent' && two)) && can(perm) && canFinish;
  const warn = next === 'send' ? (kind === 'transfer' ? 'The goods will leave this shop’s stock now.' : 'The order will be marked as sent. Stock changes when it arrives.') : count ? (d.full_count ? 'Everything that is not in the list will be set to zero.' : 'Stock will be corrected to the counted quantities.') : price ? 'The new prices apply at once.' : 'Stock will change. This cannot be undone.';
  const showFact = two && d.status !== 'draft' && d.status !== 'cancelled', known = new Map(cat.products.map((p) => [p.id, p]));
  // Numbers are new when goods arrive, and chosen from the stock when they leave.
  const receiving = d.status === 'sent' && active, outgoing = ['transfer', 'writeoff', 'order_return'].includes(kind);
  const numbers = (i: Any) => {
    if (!i.series || price) return null;
    const own = { name: i.name, series: i.series, divisible: !!i.divisible };
    if (receiving) { const q = Number(facts[i.product_id]) || 0; return q > 0 && (kind === 'order' || (i.lots?.length > 0 && q < i.qty)) ? <NumbersButton {...own} qty={q} from={kind === 'transfer' ? i.lots : undefined} value={factLots[i.product_id] ?? (kind === 'order' ? i.lots : []) ?? []} onChange={(l) => setFactLots({ ...factLots, [i.product_id]: l })} /> : <small>{lotText(i.lots)}</small>; }
    // What a supplier will send is not known when ordering.
    if (!edit || kind === 'order') return <small>{lotText(i.fact_lots ?? i.lots)}</small>;
    if (count) return <NumbersButton {...own} qty={Number(i.fact_qty) || 0} value={i.fact_lots ?? []} onChange={(l) => item(i.product_id, { fact_lots: l })} />;
    return <NumbersButton {...own} qty={Number(i.qty) || 0} from={outgoing ? known.get(i.product_id)?.lots ?? [] : undefined} value={i.lots ?? []} onChange={(l) => item(i.product_id, { lots: l })} />;
  };
  const sum = d.items.reduce((s: number, i: Any) => s + (showFact ? Number(facts[i.product_id]) || 0 : Number(count ? i.fact_qty : i.qty) || 0) * ((cost ? i.supply : i.retail) || 0), 0);
  return <Modal wide title={`${t(label)}${d.number ? ` #${d.number}` : ''}`} onClose={onClose} footer={<>
    {(draft ? !!d.id : d.status === 'sent' && here.includes(d.shop_id)) && can(perm) && <button className="btn" disabled={busy} onClick={() => setAsk('cancel')}>{t('Cancel the document')}</button>}
    {edit && <button className="btn" disabled={busy || !dirty} onClick={() => act(async () => { await pull(await save()); }, 'Draft saved')}>{t('Save draft')}</button>}
    {active && <button className="btn primary" disabled={busy || (!d.items.length && !d.full_count)} onClick={() => setAsk(next)}>{t(draft ? go : 'Receive into stock')}</button>}</>}>
    <p><Badge s={d.status} /> {d.created_at && dateTime(d.created_at)}{d.finished_at && ` → ${dateTime(d.finished_at)}`}</p>
    <fieldset className="form" disabled={!edit}>
      <Field label={t(kind === 'transfer' ? 'From shop' : 'Shop')}><Select value={d.shop_id} disabled={!!d.id || d.items.length > 0 || boot.shops.length < 2} options={boot.all_shops} onChange={(shop_id) => change({ shop_id })} /></Field>
      {kind === 'transfer' && <Field label={t('To shop')}><Select value={d.to_shop_id} empty={t('Choose')} options={boot.all_shops.filter((s: Any) => s.id !== d.shop_id)} onChange={(to_shop_id) => change({ to_shop_id })} /></Field>}
      {['import', 'order', 'order_return'].includes(kind) && <SupplierField value={d.supplier_id} disabled={!edit} onChange={(supplier_id) => change({ supplier_id })} />}
      {kind === 'writeoff' && <Field label={t('Reason')}><Text list="reasons" value={d.reason} onChange={(reason) => change({ reason })} /><datalist id="reasons">{['Damaged', 'Lost or stolen', 'Expired', 'Own use'].map((r) => <option key={r} value={t(r)} />)}</datalist></Field>}
      <Field label={t('Comment')}><Text value={d.comment} onChange={(comment) => change({ comment })} /></Field>
      {count && <div className="checks"><Check label={t('Full count: anything not listed is missing')} value={d.full_count} onChange={(v) => change({ full_count: v ? 1 : 0 })} /></div>}
    </fieldset>
    {edit && (cat.error ? <Loading error={cat.error} retry={cat.reload} /> : <ProductSearch autoFocus products={cat.products} filter={(p) => price || p.type === 'product'} onPick={add} />)}
    {edit && price && d.items.length > 0 && <div className="row wrap"><Select aria-label={t('Change prices')} value={mode.kind} onChange={(k) => setMode({ ...mode, kind: k })} options={[{ id: 'percent', name: t('Change by, %') }, ...(cost ? [{ id: 'markup', name: t('Markup on supply price, %') }] : []), { id: 'fixed', name: t('Set one price') }]} /><Text inputMode="decimal" aria-label={t('Value')} value={mode.v} onChange={(v) => setMode({ ...mode, v: v.replace(',', '.').replace(/[^\d.-]/g, '') })} /><button className="btn" disabled={!Number.isFinite(parseFloat(mode.v))} onClick={() => { const v = parseFloat(mode.v); change({ items: d.items.map((i: Any) => ({ ...i, retail: Math.max(0, mode.kind === 'fixed' ? Math.round(v) : Math.round(((mode.kind === 'markup' ? i.supply || 0 : i.was ?? known.get(i.product_id)?.retail ?? i.retail) * (1 + v / 100)) / 100) * 100) })) }); }}>{t('Apply to all')}</button></div>}
    {d.items.length > 0 && <div className="table-wrap"><table className="edit"><thead><tr><th>{t('Product')}</th>{count && <th className="r">{t('Expected')}</th>}{!price && <th className="r">{t(count ? 'Counted' : showFact ? 'Sent' : 'Quantity')}</th>}{showFact && <th className="r">{t('Received')}</th>}{count && <th className="r">{t('Difference')}</th>}{['import', 'order'].includes(kind) && cost && <th className="r">{t('Supply price')}</th>}{price && <th className="r">{t('Price now')}</th>}{['import', 'order', 'repricing'].includes(kind) && <th className="r">{t(price ? 'New price' : 'Price')}</th>}{edit && <th />}</tr></thead>
      <tbody>{d.items.map((i: Any) => { const p = known.get(i.product_id); return <tr key={i.product_id}><td>{i.name}<small>{i.barcode}</small>{numbers(i)}</td>
        {count && <td className="r">{num(i.qty)}</td>}
        {!price && <td className="r">{edit ? <Qty aria-label={`${t('Quantity')}: ${i.name}`} divisible={!!i.divisible} value={count ? i.fact_qty : i.qty} onChange={(v) => item(i.product_id, count ? { fact_qty: v } : { qty: v })} /> : num(count ? i.fact_qty : i.qty)}</td>}
        {showFact && <td className="r">{d.status === 'sent' && active ? <Qty aria-label={`${t('Received')}: ${i.name}`} divisible={!!i.divisible} value={facts[i.product_id] ?? ''} onChange={(v) => setFacts({ ...facts, [i.product_id]: v })} /> : num(i.fact_qty)}</td>}
        {count && <td className="r"><b className={i.fact_qty - i.qty < 0 ? 'neg' : ''}>{num(q3((Number(i.fact_qty) || 0) - i.qty))}</b></td>}
        {['import', 'order'].includes(kind) && cost && <td className="r">{edit ? <Qty aria-label={`${t('Supply price')}: ${i.name}`} value={i.supply ?? ''} onChange={(v) => item(i.product_id, { supply: v })} /> : num(i.supply)}</td>}
        {price && <td className="r">{num(draft ? p?.retail ?? i.was : null)}</td>}
        {['import', 'order', 'repricing'].includes(kind) && <td className="r">{edit ? <Money aria-label={`${t('Price')}: ${i.name}`} value={i.retail} onChange={(v) => item(i.product_id, { retail: v })} /> : num(i.retail)}</td>}
        {edit && <td className="r"><button className="icon" aria-label={`${t('Remove')}: ${i.name}`} onClick={() => change({ items: d.items.filter((x: Any) => x !== i) })}><Trash2 size={18} /></button></td>}</tr>; })}</tbody></table></div>}
    {d.items.length > 0 && !price && <p className="sum-line">{t(cost ? 'At supply price' : 'At retail price')}: <b>{num(Math.round(sum))}</b></p>}
    {ask && <Confirm text={t(ask === 'cancel' ? 'Cancel this document? Goods in transit return to the sender.' : warn)} yes={t(ask === 'cancel' ? 'Cancel the document' : draft ? go : 'Receive into stock')} onClose={() => setAsk(null)} onYes={() => void advance(ask)} />}
  </Modal>;
}

export function SuppliersPage() {
  const { boot, can, reload, shop } = useApp(), { data, error, reload: pull } = useLoad<Any[]>('/suppliers'), [edit, setEdit] = useState<Any | null>(null), [pay, setPay] = useState<Any | null>(null), { act, busy } = useAct(), [q, setQ] = useState('');
  const tills = boot.cashboxes.filter((c: Any) => c.shop_id === shop);
  if (!data) return <Loading error={error} retry={pull} />;
  const w = words(q);
  return <Page title={t('Suppliers')}><div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Name or phone')} /><button className="btn primary" onClick={() => setEdit({})}><Plus size={18} aria-hidden />{t('New supplier')}</button></div>
    <Table rows={data.filter((x) => w.every((y) => `${x.name} ${x.phone}`.toLowerCase().includes(y)))} empty={t('No suppliers yet')} onRow={setEdit} cols={[{ key: 'name', label: t('Name') }, { key: 'phone', label: t('Phone'), render: (s) => s.phone || '—' }, { key: 'received', label: t('Goods received'), right: true, render: (s) => num(s.received) }, { key: 'paid', label: t('Paid'), right: true, render: (s) => num(s.paid) }, { key: 'owed', label: t('We owe'), right: true, render: (s) => <b className={s.owed > 0 ? 'neg' : ''}>{num(s.owed)}</b> },
      ...(can('finance.edit') ? [{ key: 'x', label: '', right: true, render: (s: Any) => <button className="btn" onClick={(e) => { e.stopPropagation(); setPay({ supplier: s, amount: Math.max(0, s.owed) || '', cashbox_id: tills[0]?.id, payment_type_id: boot.payment_types[0].id }); }}>{t('Pay')}</button> }] : [])]} />
    {edit && <Modal title={edit.id ? t('Supplier') : t('New supplier')} onClose={() => setEdit(null)} footer={<button className="btn primary" disabled={busy} onClick={() => act(async () => { await post('/lists/suppliers', { id: edit.id, name: edit.name ?? '', phone: edit.phone ?? '', note: edit.note ?? '' }); setEdit(null); await pull(); await reload(); }, 'Saved')}>{t('Save')}</button>}><Field label={t('Name')}><Text autoFocus value={edit.name} onChange={(name) => setEdit({ ...edit, name })} /></Field><Field label={t('Phone')}><Text type="tel" value={edit.phone} onChange={(phone) => setEdit({ ...edit, phone })} /></Field><Field label={t('Note')}><Text value={edit.note} onChange={(note) => setEdit({ ...edit, note })} /></Field></Modal>}
    {pay && <Modal title={`${t('Pay')}: ${pay.supplier.name}`} onClose={() => setPay(null)} footer={<button className="btn primary" disabled={busy || !pay.amount} onClick={() => act(async () => { await post('/money', { kind: 'supplier_pay', supplier_id: pay.supplier.id, amount: pay.amount, cashbox_id: pay.cashbox_id, payment_type_id: pay.payment_type_id }); setPay(null); await pull(); }, 'Payment recorded')}>{t('Record the payment')}</button>}><Field label={t('Amount')}><Money autoFocus value={pay.amount} onChange={(amount) => setPay({ ...pay, amount })} /></Field><Field label={t('Till')}><Select value={pay.cashbox_id} options={tills} onChange={(cashbox_id) => setPay({ ...pay, cashbox_id })} /></Field><Field label={t('Payment type')}><Select value={pay.payment_type_id} options={boot.payment_types.map((p: Any) => ({ ...p, name: t(p.name) }))} onChange={(payment_type_id) => setPay({ ...pay, payment_type_id })} /></Field></Modal>}</Page>;
}
