import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleCheck, Circle, ImageUp, Plus, Star, Trash2, X } from 'lucide-react';
import './screens.css';
import { t } from './i18n.ts';
import { link, dateTime, del, num, post, readPhoto, uuid, type Any, type NewPhoto } from './lib.ts';
import { lotText, NumbersButton, type Lot } from './numbers.tsx';
import { Check, Field, Loading, Modal, Money, Pager, ProductSearch, Qty, SearchBox, Select, Table, Text, outcome, useAct, useApp, useLoad, usePages, words } from './ui.tsx';

export const UNITS = ['pcs', 'kg', 'g', 'm', 'l', 'pack'];

/** A barcode for goods that have none. It starts with 29; the server's own codes start with 20. */
const newBarcode = () => {
  const s = `29${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`, sum = [...s].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0);
  return s + ((10 - (sum % 10)) % 10);
};

/** One choice out of two or three, shown as large buttons. */
function Cards({ label, value, onChange, items }: { label: string; value: string; onChange: (v: string) => void; items: [string, string][] }) {
  return <div className="field full" role="radiogroup" aria-label={label}><span>{label}</span><div className="radio-cards">{items.map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={k === value} onClick={() => onChange(k)}>{k === value ? <CircleCheck size={18} aria-hidden /> : <Circle size={18} aria-hidden />}{l}</button>)}</div></div>;
}

function Categories({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const { boot, reload } = useApp(), { act, busy } = useAct(), [q, setQ] = useState(''), w = words(q);
  const all: Any[] = boot.categories.filter((c: Any) => !c.deleted || c.id === value), names = new Map(boot.categories.map((c: Any) => [c.id, c.name]));
  // The chosen one comes first, so it is seen without turning pages.
  const rows = all.filter((c) => w.every((x) => c.name.toLowerCase().includes(x))).sort((a, b) => Number(b.id === value) - Number(a.id === value)), pages = usePages(rows, 5);
  const add = () => act(async () => { const r = await post('/lists/categories', { name: q.trim(), parent_id: null }); await reload(); setQ(''); onChange(r.id); }, 'Saved');
  return <div className="field full"><span>{t('Category')}</span><div className="cat-box">
    <SearchBox value={q} onChange={setQ} placeholder={t('Search a category')} />
    {q.trim() && !all.some((c) => c.name.toLowerCase() === q.trim().toLowerCase()) && <button type="button" className="btn" disabled={busy} onClick={add}><Plus size={18} aria-hidden />{t('Add a category')}: {q.trim()}</button>}
    {pages.shown.map((c) => <label key={c.id} className="cat-row"><input type="checkbox" checked={c.id === value} onChange={(e) => onChange(e.target.checked ? c.id : null)} /><span>{c.name}{c.parent_id && <small>{String(names.get(c.parent_id) ?? '')}</small>}</span></label>)}
    <Pager {...pages} sizes={[5, 10, 20]} />
  </div></div>;
}

export function ProductForm({ initial, products, onClose, onSaved, onChanged }: { initial: Any; products: Any[]; onClose: () => void; onSaved: (id: string) => Promise<void>; onChanged: () => Promise<void> }) {
  const { boot, can, shop, toast, done } = useApp(), [ref] = useState(uuid), isNew = !initial.id, full = useLoad(isNew ? null : `/products/${initial.id}`), { act, busy } = useAct();
  const [d, setD] = useState<Any>({ ...initial, retail: initial.retail ?? '' }), [here, setHere] = useState(false), [part, setPart] = useState('main'), body = useRef<HTMLDivElement>(null);
  const [vary, setVary] = useState(false), [attr, setAttr] = useState([{ name: t('Size'), values: '' }]), [parts, setParts] = useState<Any[] | null>(null), [fresh, setFresh] = useState<NewPhoto[]>([]), [over, setOver] = useState(false), [opening, setOpening] = useState<Record<string, number | ''>>({}), [openLots, setOpenLots] = useState<Record<string, Lot[]>>({});
  const set = (x: Any) => setD((o: Any) => ({ ...o, ...x })), edit = can('products.edit'), goods = d.type === 'product';
  const list = parts ?? full.data?.parts?.map((p: Any) => ({ ...p })) ?? [];
  const combos = attr.filter((a) => a.name.trim() && a.values.trim()).reduce<Any[]>((acc, a) => acc.flatMap((x) => [...new Set(a.values.split(',').map((v) => v.trim()).filter(Boolean))].map((v) => ({ ...x, [a.name.trim()]: v }))), [{}]).filter((x) => Object.keys(x).length);
  const stocks = isNew && goods && !vary && can('stock.import');
  const save = () => act(async () => {
    // The same reference on a second try, after a lost answer, finds the product instead of making another.
    const send: Any = { ...d, ref: isNew ? ref : undefined, retail: d.retail === '' ? 0 : d.retail, shop_id: here ? shop : undefined };
    delete send.supply; // It comes from imports and is not asked here.
    if (d.type === 'bundle') send.parts = list;
    if (isNew && vary) { send.is_variative = 1; send.barcode = ''; send.variations = combos.map((attributes) => ({ attributes })); }
    const r = await post('/products', send);
    // The product is already saved, so a photo or a quantity that fails must not keep the form open and create it twice.
    const wrong: string[] = []; let sap: Any | null = null;
    for (const p of fresh) await post(`/products/${r.id}/photos`, p).catch((e) => wrong.push(`${t('Photo')}: ${t(e.message)}`));
    // Opening stock is an ordinary import, so it has a document, a history and reaches SAP like any other.
    if (stocks) for (const s of boot.shops) if (Number(opening[s.id]) > 0) {
      try { const doc = await post('/documents', { type: 'import', shop_id: s.id, comment: `${t('Opening stock')}: ${d.name}`, items: [{ product_id: r.id, qty: opening[s.id], lots: openLots[s.id], retail: send.retail }] }); const f = await post(`/documents/${doc.id}/finish`, {}); if (!sap || sap.status === 'done') sap = f.sap; }
      catch (e) { wrong.push(`${t('Quantity')}, ${s.name}: ${t((e as Error).message)}`); }
    }
    await onSaved(r.id);
    const saved = outcome(sap);
    done(t(isNew ? 'Product created' : 'Saved'), [String(d.name).trim(), ...(wrong.length ? [t('Not everything was saved:'), ...wrong] : saved.lines)].join('\n'), wrong.length > 0 || saved.warn);
  }, undefined, 'Saving the product…');
  const pick = (files: FileList | null) => act(async () => {
    const list = await Promise.all([...(files ?? [])].map(readPhoto));
    if (isNew) return setFresh((x) => [...x, ...list].slice(0, 10));
    for (const p of list) await post(`/products/${initial.id}/photos`, p);
    await full.reload(); await onChanged();
  });
  const photos: { key: string; src: string; main: () => void; kill: () => void }[] = isNew
    ? fresh.map((p, i) => ({ key: String(i), src: `data:image/jpeg;base64,${p.thumb}`, main: () => setFresh([p, ...fresh.filter((x) => x !== p)]), kill: () => setFresh(fresh.filter((x) => x !== p)) }))
    : (full.data?.photos ?? []).map((id: string) => ({ key: id, src: link(`/photos/${id}/thumb`), main: () => void act(async () => { await post(`/photos/${id}/main`); await full.reload(); await onChanged(); }), kill: () => void act(async () => { await del(`/photos/${id}`); await full.reload(); await onChanged(); }) }));
  const newSku = () => { let s = ''; do s = `A-${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`; while (products.some((p) => p.sku === s)); set({ sku: s }); };
  const sections: [string, string][] = [['main', 'Basics'], ...(goods ? [['series', 'Series'] as [string, string]] : []), ['prices', 'Prices'], ...(goods && (!isNew || stocks) ? [['stock', 'Stock'] as [string, string]] : []), ['traits', 'Characteristics']];
  // The side menu marks the section that has been scrolled up to the top.
  useEffect(() => {
    const follow = () => {
      const form = body.current, menu = form?.querySelector('nav'); if (!form || !menu) return;
      const line = menu.getBoundingClientRect().top + 80, passed = [...form.querySelectorAll('section')].filter((s) => s.getBoundingClientRect().top <= line);
      if (passed.length) setPart(passed[passed.length - 1]!.id.slice('part-'.length));
    };
    addEventListener('scroll', follow, true);
    return () => removeEventListener('scroll', follow, true);
  }, []);
  const jump = (k: string) => { setPart(k); body.current!.querySelector(`#part-${k}`)!.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
  const section = (k: string, title: string, children: ReactNode) => <section id={`part-${k}`} aria-label={t(title)}><h2 className="rule">{t(title)}</h2>{children}</section>;
  const make = (fn: () => void) => <button type="button" className="link make" onClick={fn}>{t('Generate')}</button>;
  return <Modal full title={isNew ? t('New product') : initial.name} onClose={onClose} action={edit && <button className="btn primary" disabled={busy || !String(d.name ?? '').trim() || (isNew && vary && !combos.length)} onClick={save}>{t(isNew ? 'Create' : 'Save')}</button>}>
    <div className="pform" ref={body}>
      <nav aria-label={t('Details')}>{sections.map(([k, l]) => <button key={k} aria-current={part === k ? 'true' : undefined} onClick={() => jump(k)}>{t(l)}</button>)}</nav>
      <fieldset disabled={!edit}>
        {section('main', 'Basics', <div className="form">
          {isNew && <Cards label={t('Product type')} value={d.type} onChange={(type) => { set({ type, series: 0 }); setVary(false); }} items={[['product', t('Product')], ['service', t('Service')]]} />}
          {isNew && goods && <Cards label={t('Variations')} value={vary ? '1' : ''} onChange={(v) => setVary(!!v)} items={[['', t('Simple')], ['1', t('With variations')]]} />}
          <div className="full"><Field label={`${t('Name')} *`}><Text autoFocus={isNew} required value={d.name} onChange={(name) => set({ name })} /></Field></div>
          <div className="field"><span>{t('SKU')}</span><div className="with-make"><Text aria-label={t('SKU')} value={d.sku} onChange={(sku) => set({ sku })} />{edit && make(newSku)}</div></div>
          {!vary && <div className="field"><span>{t('Barcode')}</span><div className="with-make"><Text aria-label={t('Barcode')} value={d.barcode} onChange={(barcode) => set({ barcode })} />{edit && make(() => set({ barcode: newBarcode() }))}</div>{isNew && <small>{t('Leave empty to create one')}</small>}</div>}
          <Field label={t('Unit')}><Select value={d.unit} onChange={(unit) => set({ unit, divisible: ['kg', 'g', 'm', 'l'].includes(unit) ? 1 : 0 })} options={UNITS.map((id) => ({ id, name: t(id) }))} /></Field>
          {!isNew && <div className="checks"><Check label={t('Archived: hidden from the till')} value={d.archived} onChange={(v) => set({ archived: v ? 1 : 0 })} /></div>}
          {vary && <div className="full">{attr.map((a, i) => <div className="row" key={i}><Field label={t('Property')}><Text list="attributes" value={a.name} onChange={(name) => setAttr(attr.map((x, j) => (j === i ? { ...x, name } : x)))} /></Field><Field label={t('Values, separated by commas')}><Text value={a.values} placeholder="S, M, L" onChange={(values) => setAttr(attr.map((x, j) => (j === i ? { ...x, values } : x)))} /></Field></div>)}
            <datalist id="attributes">{boot.attributes.filter((x: Any) => !x.deleted).map((x: Any) => <option key={x.id} value={x.name} />)}</datalist>
            <div className="row">{attr.length < 3 && <button type="button" className="btn" onClick={() => setAttr([...attr, { name: t('Colour'), values: '' }])}><Plus size={16} aria-hidden />{t('Another property')}</button>}<span>{t('Variations to be created')}: {combos.length}</span></div></div>}
          {d.type === 'bundle' && <div className="full"><h3>{t('What is in the bundle')}</h3><ProductSearch products={products} filter={(p) => p.type === 'product'} onPick={(p) => { if (!list.some((x: Any) => x.product_id === p.id)) setParts([...list, { product_id: p.id, name: p.name, qty: 1 }]); }} />
            {list.map((x: Any) => <div className="row" key={x.product_id}><span className="grow">{x.name}</span><Qty aria-label={`${t('Quantity')}: ${x.name}`} value={x.qty} onChange={(qty) => setParts(list.map((y: Any) => (y === x ? { ...y, qty } : y)))} /><button type="button" className="icon" aria-label={`${t('Remove')}: ${x.name}`} onClick={() => setParts(list.filter((y: Any) => y !== x))}><Trash2 size={18} /></button></div>)}</div>}
          {(edit || photos.length > 0) && <div className="field full"><span>{t('Photo')}</span>
            {photos.length > 0 && <div className="photos">{photos.map((p, i) => <div key={p.key} className={i ? 'shot' : 'shot main'}><img src={p.src} alt={`${t('Photo')} ${i + 1}`} />{i === 0 ? <span>{t('Main')}</span> : edit && <button type="button" aria-label={`${t('Make this the main photo')}: ${i + 1}`} title={t('Make this the main photo')} onClick={p.main}><Star size={14} /></button>}{edit && <button type="button" className="kill" aria-label={`${t('Delete the photo')}: ${i + 1}`} title={t('Delete the photo')} onClick={p.kill}><X size={14} /></button>}</div>)}</div>}
            {edit && photos.length < 10 && <label className={`drop${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void pick(e.dataTransfer.files); }}><ImageUp size={30} aria-hidden /><b>{t('Drag photos here')}</b><span>{t('or click to choose')}</span><input type="file" accept="image/*" multiple disabled={busy} aria-label={t('Add photos')} onChange={(e) => { const el = e.target; void pick(el.files).then(() => { el.value = ''; }); }} /></label>}</div>}
          <Categories value={d.category_id ?? null} onChange={(category_id) => set({ category_id })} />
        </div>)}
        {goods && section('series', 'Series', <div className="form"><Cards label={t('Series accounting')} value={String(d.series || '')} onChange={(v) => { set({ series: Number(v) }); setOpenLots({}); }} items={[['', t('Without numbers')], ['1', t('Serial number')], ['2', t('Batch number')]]} />{!!d.series && <p className="hint full">{t(d.series === 1 ? 'Every unit has its own number, entered when goods arrive and when they are sold.' : 'Many units share one number, entered when goods arrive and when they are sold.')}</p>}</div>)}
        {section('prices', 'Prices', <div className="form">
          <Field label={`${t('Price')} *`}><div className="with-unit"><Money value={d.retail} onChange={(retail) => set({ retail })} /><i>UZS</i></div></Field>
          {!isNew && boot.all_shops.length > 1 && <div className="checks"><Check label={t('Change the price only in the current shop')} value={here} onChange={setHere} /></div>}
        </div>)}
        {goods && (!isNew || stocks) && section('stock', 'Stock', <>
          {stocks && <table className="opening"><thead><tr><th>{t('Shop')}</th><th>{t('Quantity')}</th></tr></thead><tbody>{boot.shops.map((s: Any) => <tr key={s.id}><td>{s.name}</td><td><div className="with-unit"><Qty divisible={!!d.divisible} placeholder="0" aria-label={`${t('Quantity')}: ${s.name}`} value={opening[s.id] ?? ''} onChange={(v) => setOpening({ ...opening, [s.id]: v })} /><i>{t(d.unit)}</i></div>{!!d.series && Number(opening[s.id]) > 0 && <NumbersButton name={s.name} series={d.series} divisible={!!d.divisible} qty={Number(opening[s.id])} value={openLots[s.id] ?? []} onChange={(l) => setOpenLots({ ...openLots, [s.id]: l })} />}</td></tr>)}</tbody></table>}
          <div className="form"><Field label={t('Warn when stock is at or below')}><Qty value={d.min_stock ?? ''} onChange={(min_stock) => set({ min_stock })} /></Field></div>
          {!isNew && (!full.data ? <Loading error={full.error} retry={full.reload} /> : <>
            <Table rows={full.data.shops} empty="" cols={[{ key: 'name', label: t('Shop') }, { key: 'qty', label: t('Quantity'), right: true, render: (r) => num(r.qty) }, ...(d.series ? [{ key: 'lots', label: t('Numbers'), render: (r: Any) => lotText(r.lots) || '—' }] : []), { key: 'retail', label: t('Price'), right: true, render: (r) => num(r.retail) }]} />
            <h3>{t('Movements')}</h3><Table rows={full.data.movements} empty={t('No movements yet')} cols={[{ key: 'at', label: t('Date'), render: (r) => dateTime(r.at) }, { key: 'kind', label: t('Operation'), render: (r) => t(`mv.${r.kind}`) }, { key: 'shop', label: t('Shop') }, { key: 'user', label: t('Employee'), wide: true }, { key: 'qty', label: t('Quantity'), right: true, render: (r) => <b className={r.qty < 0 ? 'neg' : 'pos-n'}>{r.qty > 0 ? '+' : ''}{num(r.qty)}</b> }]} /></>)}</>)}
        {section('traits', 'Characteristics', <div className="form two">
          <Field label={t('Brand')}><Select value={d.brand_id} onChange={(brand_id) => set({ brand_id })} options={boot.brands.filter((b: Any) => !b.deleted || b.id === d.brand_id)} empty={t('Choose')} /></Field>
          <Field label={t('Supplier')}><Select value={d.supplier_id} onChange={(supplier_id) => set({ supplier_id })} options={boot.suppliers} empty={t('Choose')} /></Field>
          {boot.characteristics.filter((c: Any) => !c.deleted).map((c: Any) => <Field key={c.id} label={c.name}><Text value={d.traits?.[c.id] ?? ''} onChange={(v) => set({ traits: { ...d.traits, [c.id]: v } })} /></Field>)}
        </div>)}
      </fieldset>
    </div>
  </Modal>;
}
