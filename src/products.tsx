import { useMemo, useState } from 'react';
import { Download, FileUp, ImagePlus, Plus, Printer, Star, Trash2, X } from 'lucide-react';
import { t } from './i18n.ts';
import { dateTime, del, num, post, readPhoto, type Any, type NewPhoto } from './lib.ts';
import { Check, Chips, Confirm, Field, Loading, matches, Modal, Money, Page, Photo, ProductSearch, Qty, SearchBox, Select, Table, Tabs, Text, useAct, useApp, useCatalog, useLoad, words } from './ui.tsx';
import { printLabels } from './print.tsx';
import { download, readTable } from './xlsx.ts';

export const UNITS = ['pcs', 'kg', 'g', 'm', 'l', 'pack'];
const FIELDS = ['name', 'barcode', 'sku', 'category', 'brand', 'supplier', 'unit', 'supply', 'retail', 'qty'];

export function Products() {
  const { boot, can } = useApp(), cat = useCatalog();
  const [tab, setTab] = useState('list'), [q, setQ] = useState(''), [group, setGroup] = useState(''), [show, setShow] = useState('active'), [edit, setEdit] = useState<Any | null>(null), [imp, setImp] = useState(false), [labels, setLabels] = useState(false);
  const cats = new Map(boot.categories.map((c: Any) => [c.id, c.name])), brands = new Map(boot.brands.map((c: Any) => [c.id, c.name]));
  const rows = useMemo(() => {
    const w = words(q);
    return cat.products.filter((p) => !p.is_variative && (show === 'all' || (show === 'archived' ? p.archived : !p.archived)) && (show !== 'low' || (p.type === 'product' && p.qty <= p.min_stock)) && (!group || p.category_id === group) && (!w.length || matches(p, w)));
  }, [cat.products, q, group, show]);
  const cost = can('products.cost');
  const kinds: Record<string, (p: Any) => boolean> = { all: () => true, active: (p) => !p.archived, low: (p) => !p.archived && p.type === 'product' && p.qty <= p.min_stock, archived: (p) => !!p.archived };
  const many = (k: string) => num(cat.products.filter((p) => !p.is_variative && kinds[k]!(p)).length);
  return <Page title={t('Products')} actions={tab === 'list' && <>
    <button className="btn" onClick={() => setLabels(true)}><Printer size={16} aria-hidden />{t('Price tags')}</button>
    <button className="btn" onClick={() => download('products', [[...FIELDS.filter((f) => f !== 'supply' || cost)], ...rows.map((p) => FIELDS.filter((f) => f !== 'supply' || cost).map((f) => (f === 'category' ? cats.get(p.category_id) : f === 'brand' ? brands.get(p.brand_id) : f === 'supplier' ? boot.suppliers.find((s: Any) => s.id === p.supplier_id)?.name : p[f])))])}><Download size={16} aria-hidden />Excel</button>
    {can('products.edit') && can('stock.import') && <button className="btn" onClick={() => setImp(true)}><FileUp size={16} aria-hidden />{t('Import file')}</button>}
    {can('products.edit') && <button className="btn primary" onClick={() => setEdit({ type: 'product', unit: 'pcs' })}><Plus size={16} aria-hidden />{t('New product')}</button>}</>}>
    {can('products.edit') && <Tabs value={tab} onChange={setTab} items={[['list', t('Catalog')], ['categories', t('Categories')], ['brands', t('Brands')]]} />}
    {tab !== 'list' ? <NameList key={tab} list={tab} rows={boot[tab]} tree={tab === 'categories'} /> : !cat.ready ? <Loading error={cat.error} retry={cat.reload} /> : <>
      <Chips label={t('Show')} value={show} onChange={setShow} items={[['all', `${t('All')} (${many('all')})`], ['active', `${t('Active')} (${many('active')})`], ['low', `${t('Running low')} (${many('low')})`], ['archived', `${t('Archived')} (${many('archived')})`]]} />
      <div className="filters"><SearchBox value={q} onChange={setQ} placeholder={t('Name, SKU or barcode')} /><Select aria-label={t('Category')} value={group} onChange={setGroup} options={boot.categories} empty={t('All categories')} /></div>
      <Table rows={rows} onRow={(p) => setEdit(p)} empty={cat.products.length ? t('Nothing found') : t('There are no products yet. Add one, or import a file.')} cols={[
        { key: 'name', label: t('Product'), render: (p) => <span className="goods"><Photo id={p.photo} /><span>{p.name}<small>{[p.sku, p.barcode].filter(Boolean).join(' / ')}</small></span></span> }, { key: 'category_id', label: t('Category'), wide: true, render: (p) => (cats.get(p.category_id) as string) ?? '—' },
        ...(cost ? [{ key: 'supply', label: t('Supply price'), right: true, wide: true, render: (p: Any) => num(p.supply) }] : []), { key: 'retail', label: t('Price'), right: true, render: (p) => <b className="price">{num(p.retail)}</b> },
        { key: 'qty', label: t('Here'), right: true, render: (p) => (p.type !== 'product' ? '—' : <b className={p.qty <= p.min_stock ? 'neg' : ''}>{num(p.qty)}</b>) }, ...(boot.all_shops.length > 1 ? [{ key: 'qty_all', label: t('All shops'), right: true, wide: true, render: (p: Any) => (p.type !== 'product' ? '—' : num(p.qty_all)) }] : [])]} /></>}
    {edit && <ProductForm initial={edit} products={cat.products} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await cat.reload(); }} onChanged={cat.reload} />}
    {imp && <ImportFile onClose={() => setImp(false)} onDone={cat.reload} />}
    {labels && <Labels products={cat.products} onClose={() => setLabels(false)} />}
  </Page>;
}

/** Edits a short list of names: categories, brands, payment types and so on. */
export function NameList({ list, rows, tree, extra }: { list: string; rows: Any[]; tree?: boolean; extra?: Any }) {
  const { reload } = useApp(), { act, busy } = useAct(), [edit, setEdit] = useState<Any | null>(null), [kill, setKill] = useState<Any | null>(null);
  const names = new Map(rows.map((r) => [r.id, r.name]));
  return <><button className="btn" onClick={() => setEdit({ ...extra })}><Plus size={16} aria-hidden />{t('Add')}</button>
    <Table rows={rows} empty={t('Nothing here yet')} onRow={setEdit} cols={[{ key: 'name', label: t('Name'), render: (r) => t(r.name) }, ...(tree ? [{ key: 'parent_id', label: t('Inside'), render: (r: Any) => names.get(r.parent_id) ?? '—' }] : []), { key: 'x', label: '', right: true, render: (r) => <button className="icon" aria-label={`${t('Delete')}: ${r.name}`} onClick={(e) => { e.stopPropagation(); setKill(r); }}><Trash2 size={18} /></button> }]} />
    {edit && <Modal title={edit.id ? t('Edit') : t('Add')} onClose={() => setEdit(null)} footer={<button className="btn primary" disabled={busy} onClick={() => act(async () => { await post(`/lists/${list}`, edit); await reload(); setEdit(null); }, 'Saved')}>{t('Save')}</button>}><Field label={t('Name')}><Text autoFocus value={edit.name} onChange={(name) => setEdit({ ...edit, name })} /></Field>{tree && <Field label={t('Inside')}><Select value={edit.parent_id} onChange={(parent_id) => setEdit({ ...edit, parent_id })} options={rows.filter((r) => r.id !== edit.id) as any} empty={t('Top level')} /></Field>}</Modal>}
    {kill && <Confirm text={`${t('Delete')} “${t(kill.name)}”?`} yes={t('Delete')} onClose={() => setKill(null)} onYes={() => act(async () => { await del(`/lists/${list}/${kill.id}`); await reload(); }, 'Deleted')} />}</>;
}

function ProductForm({ initial, products, onClose, onSaved, onChanged }: { initial: Any; products: Any[]; onClose: () => void; onSaved: () => Promise<void>; onChanged: () => Promise<void> }) {
  const { boot, can, shop, toast } = useApp(), isNew = !initial.id, full = useLoad(isNew ? null : `/products/${initial.id}`), { act, busy } = useAct();
  const [d, setD] = useState<Any>({ ...initial, supply: initial.supply ?? '', retail: initial.retail ?? '' }), [tab, setTab] = useState('main'), [here, setHere] = useState(false);
  const [vary, setVary] = useState(false), [attr, setAttr] = useState([{ name: t('Size'), values: '' }]), [parts, setParts] = useState<Any[] | null>(null), [fresh, setFresh] = useState<NewPhoto[]>([]);
  const set = (x: Any) => setD((o: Any) => ({ ...o, ...x })), edit = can('products.edit'), cost = can('products.cost');
  const list = parts ?? full.data?.parts?.map((p: Any) => ({ ...p })) ?? [];
  const combos = attr.filter((a) => a.name.trim() && a.values.trim()).reduce<Any[]>((acc, a) => acc.flatMap((x) => [...new Set(a.values.split(',').map((v) => v.trim()).filter(Boolean))].map((v) => ({ ...x, [a.name.trim()]: v }))), [{}]).filter((x) => Object.keys(x).length);
  const save = () => act(async () => {
    const body: Any = { ...d, retail: d.retail === '' ? 0 : d.retail, shop_id: here ? shop : undefined };
    if (cost) body.supply = Number(d.supply) || 0; else delete body.supply;
    if (d.type === 'bundle') body.parts = list;
    if (isNew && vary) { body.is_variative = 1; body.barcode = ''; body.variations = combos.map((attributes) => ({ attributes })); }
    const r = await post('/products', body);
    // The product is already saved, so a photo that fails must not keep the form open and create it twice.
    for (const p of fresh) await post(`/products/${r.id}/photos`, p).catch((e) => toast(t(e.message), true));
    await onSaved();
  }, 'Saved');
  const pick = (files: FileList | null) => act(async () => {
    const list = await Promise.all([...(files ?? [])].map(readPhoto));
    if (isNew) return setFresh((x) => [...x, ...list].slice(0, 10));
    for (const p of list) await post(`/products/${initial.id}/photos`, p);
    await full.reload(); await onChanged();
  });
  const photos: { key: string; src: string; main: () => void; kill: () => void }[] = isNew
    ? fresh.map((p, i) => ({ key: String(i), src: `data:image/jpeg;base64,${p.thumb}`, main: () => setFresh([p, ...fresh.filter((x) => x !== p)]), kill: () => setFresh(fresh.filter((x) => x !== p)) }))
    : (full.data?.photos ?? []).map((id: string) => ({ key: id, src: `/api/photos/${id}/thumb`, main: () => void act(async () => { await post(`/photos/${id}/main`); await full.reload(); await onChanged(); }), kill: () => void act(async () => { await del(`/photos/${id}`); await full.reload(); await onChanged(); }) }));
  const names = (l: Any[]) => l as { id: string; name: string }[];
  return <Modal wide title={isNew ? t('New product') : initial.name} onClose={onClose} footer={edit && tab === 'main' && <button className="btn primary" disabled={busy || (isNew && vary && !combos.length)} onClick={save}>{t('Save')}</button>}>
    {!isNew && <Tabs value={tab} onChange={setTab} items={[['main', t('Details')], ...(d.type === 'product' ? [['stock', t('Stock and history')]] : [])] as any} />}
    {tab === 'stock' ? (!full.data ? <Loading error={full.error} retry={full.reload} /> : <>
      <Table rows={full.data.shops} empty="" cols={[{ key: 'name', label: t('Shop') }, { key: 'qty', label: t('Quantity'), right: true, render: (r) => num(r.qty) }, ...(cost ? [{ key: 'supply', label: t('Supply price'), right: true, render: (r: Any) => num(r.supply) }] : []), { key: 'retail', label: t('Price'), right: true, render: (r) => num(r.retail) }]} />
      <h3>{t('Movements')}</h3><Table rows={full.data.movements} empty={t('No movements yet')} cols={[{ key: 'at', label: t('Date'), render: (r) => dateTime(r.at) }, { key: 'kind', label: t('Operation'), render: (r) => t(`mv.${r.kind}`) }, { key: 'shop', label: t('Shop') }, { key: 'user', label: t('Employee') }, { key: 'qty', label: t('Quantity'), right: true, render: (r) => <b className={r.qty < 0 ? 'neg' : 'pos-n'}>{r.qty > 0 ? '+' : ''}{num(r.qty)}</b> }]} /></>)
      : <fieldset disabled={!edit} className="form">
        {(edit || photos.length > 0) && <div className="full photos">{photos.map((p, i) => <div key={p.key} className={i ? 'shot' : 'shot main'}><img src={p.src} alt={`${t('Photo')} ${i + 1}`} />{i === 0 ? <span>{t('Main')}</span> : edit && <button type="button" aria-label={`${t('Make this the main photo')}: ${i + 1}`} title={t('Make this the main photo')} onClick={p.main}><Star size={14} /></button>}{edit && <button type="button" className="kill" aria-label={`${t('Delete the photo')}: ${i + 1}`} title={t('Delete the photo')} onClick={p.kill}><X size={14} /></button>}</div>)}
          {edit && photos.length < 10 && <label className="shot-add"><ImagePlus size={22} aria-hidden /><span>{t('Add photos')}</span><input type="file" accept="image/*" multiple disabled={busy} onChange={(e) => { const el = e.target; void pick(el.files).then(() => { el.value = ''; }); }} /></label>}</div>}
        {isNew && <Field label={t('Kind')}><Select value={d.type} onChange={(type) => { set({ type }); setVary(false); }} options={[{ id: 'product', name: t('Product') }, { id: 'service', name: t('Service') }, { id: 'bundle', name: t('Bundle') }]} /></Field>}
        <Field label={t('Name')}><Text autoFocus={isNew} value={d.name} onChange={(name) => set({ name })} /></Field>
        <Field label={t('SKU')}><Text value={d.sku} onChange={(sku) => set({ sku })} /></Field>
        {!vary && <Field label={t('Barcode')} hint={isNew ? t('Leave empty to create one') : undefined}><Text value={d.barcode} onChange={(barcode) => set({ barcode })} /></Field>}
        <Field label={t('Category')}><Select value={d.category_id} onChange={(category_id) => set({ category_id })} options={names(boot.categories)} empty="—" /></Field>
        <Field label={t('Brand')}><Select value={d.brand_id} onChange={(brand_id) => set({ brand_id })} options={names(boot.brands)} empty="—" /></Field>
        <Field label={t('Supplier')}><Select value={d.supplier_id} onChange={(supplier_id) => set({ supplier_id })} options={names(boot.suppliers)} empty="—" /></Field>
        <Field label={t('Unit')}><Select value={d.unit} onChange={(unit) => set({ unit, divisible: ['kg', 'g', 'm', 'l'].includes(unit) ? 1 : 0 })} options={UNITS.map((id) => ({ id, name: t(id) }))} /></Field>
        {cost && d.type !== 'bundle' && <Field label={t('Supply price')}><Qty value={d.supply} onChange={(supply) => set({ supply })} /></Field>}
        <Field label={t('Price')}><Money value={d.retail} onChange={(retail) => set({ retail })} /></Field>
        <Field label={t('VAT, %')} hint={t('Empty: as in the company settings')}><Text inputMode="decimal" value={d.vat ?? ''} placeholder={boot.vat} onChange={(vat) => set({ vat })} /></Field>
        {d.type === 'product' && <Field label={t('Warn when stock is at or below')}><Qty value={d.min_stock ?? ''} onChange={(min_stock) => set({ min_stock })} /></Field>}
        <div className="checks"><Check label={t('Can be sold in parts (1.5 kg)')} value={d.divisible} onChange={(v) => set({ divisible: v ? 1 : 0 })} />
          {!isNew && boot.all_shops.length > 1 && <Check label={t('Change the price only in the current shop')} value={here} onChange={setHere} />}{!isNew && <Check label={t('Archived: hidden from the till')} value={d.archived} onChange={(v) => set({ archived: v ? 1 : 0 })} />}
          {isNew && d.type === 'product' && <Check label={t('Has sizes, colours or other variations')} value={vary} onChange={setVary} />}</div>
        {vary && <div className="full">{attr.map((a, i) => <div className="row" key={i}><Field label={t('Property')}><Text value={a.name} onChange={(name) => setAttr(attr.map((x, j) => (j === i ? { ...x, name } : x)))} /></Field><Field label={t('Values, separated by commas')}><Text value={a.values} placeholder="S, M, L" onChange={(values) => setAttr(attr.map((x, j) => (j === i ? { ...x, values } : x)))} /></Field></div>)}
          {attr.length < 3 && <button type="button" className="btn" onClick={() => setAttr([...attr, { name: t('Colour'), values: '' }])}><Plus size={16} aria-hidden />{t('Another property')}</button>}<p>{t('Variations to be created')}: {combos.length}</p></div>}
        {d.type === 'bundle' && <div className="full"><h3>{t('What is in the bundle')}</h3><ProductSearch products={products} filter={(p) => p.type === 'product'} onPick={(p) => { if (!list.some((x: Any) => x.product_id === p.id)) setParts([...list, { product_id: p.id, name: p.name, qty: 1 }]); }} />
          {list.map((x: Any) => <div className="row" key={x.product_id}><span className="grow">{x.name}</span><Qty aria-label={`${t('Quantity')}: ${x.name}`} value={x.qty} onChange={(qty) => setParts(list.map((y: Any) => (y === x ? { ...y, qty } : y)))} /><button type="button" className="icon" aria-label={`${t('Remove')}: ${x.name}`} onClick={() => setParts(list.filter((y: Any) => y !== x))}><Trash2 size={18} /></button></div>)}</div>}
        <Field label={t('Description')}><textarea value={d.description ?? ''} rows={2} onChange={(e) => set({ description: e.target.value })} /></Field>
      </fieldset>}
  </Modal>;
}

function ImportFile({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const { shop, boot, reload } = useApp(), { act, busy } = useAct(), [rows, setRows] = useState<Any[] | null>(null), [res, setRes] = useState<Any | null>(null), [err, setErr] = useState('');
  const read = async (f?: File) => {
    setErr(''); setRows(null); if (!f) return;
    try {
      const [head, ...body] = await readTable(f), keys = (head ?? []).map((h) => h.trim().toLowerCase());
      if (!keys.includes('name') || !keys.includes('retail')) throw new Error('The first row must contain the column names from the template');
      setRows(body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()]).filter(([k]) => FIELDS.includes(k!))) as Any).map((r) => { for (const k of ['supply', 'retail', 'qty']) if (r[k]) r[k] = r[k].replace(/[\s\u00a0]/g, '').replace(',', '.'); return r; }));
    } catch (e) { setErr((e as Error).message); }
  };
  return <Modal title={t('Import file')} onClose={onClose} footer={res ? <button className="btn primary" onClick={onClose}>{t('Done')}</button> : <button className="btn primary" disabled={!rows?.length || busy} onClick={() => act(async () => { setRes(await post('/products/import', { shop_id: shop, rows })); await reload(); await onDone(); })}>{t('Load')}{rows ? ` (${rows.length})` : ''}</button>}>
    {res ? <p>{t('New products')}: {res.created}. {t('Already in the catalog')}: {res.existing}. {t('Stock added for')}: {res.stocked}.</p> : <>
      <p>{t('Fill in the template and choose the file. Quantities are received into')}: <b>{boot.shops.find((s: Any) => s.id === shop)?.name}</b>.</p>
      <button className="btn" onClick={() => download('template', [FIELDS, ['Example shirt', '', 'SH-1', 'Shirts', 'Brand', 'Supplier', 'pcs', 50000, 90000, 10]])}><Download size={16} aria-hidden />{t('Download the template')}</button>
      <Field label={t('Excel or CSV file')}><input type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={(e) => void read(e.target.files?.[0])} /></Field>{err && <p className="error" role="alert">{t(err)}</p>}
      {rows && <Table rows={rows.slice(0, 5)} empty={t('The file has no rows')} cols={['name', 'barcode', 'retail', 'qty'].map((k) => ({ key: k, label: k }))} />}</>}
  </Modal>;
}

function Labels({ products, onClose }: { products: Any[]; onClose: () => void }) {
  const { boot } = useApp(), [list, setList] = useState<{ p: Any; n: number | '' }[]>([]), total = list.reduce((s, x) => s + (x.n || 0), 0);
  return <Modal title={t('Price tags')} onClose={onClose} footer={<button className="btn primary" disabled={!total || total > 1000} onClick={() => printLabels(list.map((x) => ({ p: x.p, n: Math.floor(x.n || 0) })), boot.company)}><Printer size={16} aria-hidden />{t('Print')} ({total})</button>}>
    <p>{t('Labels are 58 × 40 mm.')}</p><ProductSearch autoFocus products={products} onPick={(p) => setList((l) => (l.some((x) => x.p.id === p.id) ? l.map((x) => (x.p.id === p.id ? { ...x, n: (x.n || 0) + 1 } : x)) : [...l, { p, n: Math.max(1, Math.floor(p.qty)) }]))} />
    {list.map((x) => <div className="row" key={x.p.id}><span className="grow">{x.p.name}</span><Qty divisible={false} aria-label={`${t('How many')}: ${x.p.name}`} value={x.n} onChange={(n) => setList(list.map((y) => (y === x ? { ...y, n } : y)))} /><button className="icon" aria-label={`${t('Remove')}: ${x.p.name}`} onClick={() => setList(list.filter((y) => y !== x))}><Trash2 size={18} /></button></div>)}
  </Modal>;
}
