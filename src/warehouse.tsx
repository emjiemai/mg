import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { t } from './i18n.ts';
import { dateTime, get, load, num, post, q3, store, type Any } from './lib.ts';
import { Badge, Check, Confirm, Field, Loading, Modal, Money, Page, ProductSearch, Qty, Select, Table, Tabs, Text, useAct, useApp, useCatalog, useLoad } from './ui.tsx';

const TYPES: [string, string, string, string][] = [
  // type, tab label, permission, button that completes a draft
  ['import', 'Imports', 'stock.import', 'Receive into stock'], ['order', 'Purchase orders', 'stock.import', 'Send the order'], ['order_return', 'Returns to suppliers', 'stock.import', 'Return to the supplier'],
  ['transfer', 'Transfers', 'stock.transfer', 'Send the goods'], ['writeoff', 'Write-offs', 'stock.writeoff', 'Write off'], ['stocktaking', 'Stocktaking', 'stock.count', 'Finish the count'], ['repricing', 'Repricing', 'stock.reprice', 'Apply the prices'],
];
export function Warehouse() {
  const { can } = useApp(), [tab, setTab] = useState('import'), [open, setOpen] = useState<string | null>(null);
  const type = TYPES.find((x) => x[0] === tab), docs = useLoad<Any[]>(type ? `/documents?type=${tab}` : null);
  return <Page title={t('Warehouse')} actions={type && can(type[2]) && <button className="btn primary" onClick={() => setOpen('new')}><Plus size={16} aria-hidden />{t('New document')}</button>}>
    <Tabs value={tab} onChange={setTab} items={[...TYPES.map((x) => [x[0], t(x[1])]), ...(can('stock.import') ? [['suppliers', t('Suppliers')]] : [])] as any} />
    {tab === 'suppliers' ? <Suppliers /> : !docs.data ? <Loading error={docs.error} retry={docs.reload} /> : <Table rows={docs.data} empty={t('No documents yet')} onRow={(d) => setOpen(d.id)} cols={[
      { key: 'number', label: '№', render: (d) => `#${d.number}` }, { key: 'created_at', label: t('Date'), render: (d) => dateTime(d.created_at) }, { key: 'status', label: t('Status'), render: (d) => <Badge s={d.status} /> }, { key: 'shop', label: t('Shop'), render: (d) => (d.to_shop ? `${d.shop} → ${d.to_shop}` : d.shop) },
      ...(['import', 'order', 'order_return'].includes(tab) ? [{ key: 'supplier', label: t('Supplier') }] : []), ...(tab === 'writeoff' ? [{ key: 'reason', label: t('Reason') }] : []), { key: 'user', label: t('Employee') }, { key: 'lines', label: t('Products'), right: true },
      ...(tab === 'repricing' ? [] : [{ key: 'units', label: t('Quantity'), right: true, render: (d: Any) => num(d.units) }, { key: 'amount', label: t('Sum'), right: true, render: (d: Any) => num(Math.round(d.amount)) }])]} />}
    {open && type && <Doc key={open} id={open} type={type} onClose={() => { setOpen(null); void docs.reload(); }} />}
  </Page>;
}

function Doc({ id, type, onClose }: { id: string; type: (typeof TYPES)[0]; onClose: () => void }) {
  const [kind, label, perm, go] = type, { boot, shop, can, toast } = useApp(), cat = useCatalog(), { act, busy } = useAct();
  const [d, setD] = useState<Any | null>(id === 'new' ? { type: kind, status: 'draft', shop_id: shop, items: [], full_count: 0 } : null), [err, setErr] = useState<string | null>(null), [dirty, setDirty] = useState(false), [ask, setAsk] = useState<string | null>(null), [facts, setFacts] = useState<Record<string, number | ''>>({}), [mode, setMode] = useState<Any>({ kind: 'percent', v: '' });
  const local = `doc:${kind}:${id === 'new' ? shop : id}`;
  const pull = async (x: string) => { try { const r = await get(`/documents/${x}`); setD(r); setDirty(false); setFacts(Object.fromEntries(r.items.map((i: Any) => [i.product_id, i.fact_qty ?? i.qty]))); } catch (e) { setErr((e as Error).message); } };
  // Unsaved counting work stays on the device, so losing the connection or closing the tab does not lose it.
  useEffect(() => { void (async () => { if (id !== 'new') await pull(id); const saved = await load<Any>(local).catch(() => null); if (saved) { setD((cur) => (!cur || cur.status === 'draft' ? saved : cur)); setDirty(true); toast(t('Unsaved changes were restored')); } })(); }, []);
  const change = (x: Any) => { const n = { ...d, ...x }; setD(n); setDirty(true); void store(local, n).catch(() => {}); };
  if (!d) return <Modal title={t(label)} onClose={onClose}><Loading error={err} /></Modal>;
  const draft = d.status === 'draft', edit = draft && can(perm), cost = can('products.cost'), two = kind === 'transfer' || kind === 'order', count = kind === 'stocktaking', price = kind === 'repricing';
  const item = (p: string, x: Any) => change({ items: d.items.map((i: Any) => (i.product_id === p ? { ...i, ...x } : i)) });
  const add = (p: Any) => {
    const has = d.items.find((i: Any) => i.product_id === p.id), k = count ? 'fact_qty' : 'qty';
    if (has) { if (!price) item(p.id, { [k]: q3((Number(has[k]) || 0) + 1) }); }
    else change({ items: [{ product_id: p.id, name: p.name, barcode: p.barcode, divisible: p.divisible, unit: p.unit, qty: count ? p.qty : 1, fact_qty: count ? 1 : null, supply: p.supply ?? undefined, retail: p.retail, was: p.retail }, ...d.items] });
  };
  const save = async (): Promise<string> => { const r = await post('/documents', { ...d, id: d.id, items: d.items.map((i: Any) => ({ product_id: i.product_id, qty: i.qty, fact_qty: i.fact_qty, supply: cost ? i.supply : undefined, retail: i.retail })) }); await store(local, null).catch(() => {}); return r.id; };
  const advance = (a: string) => act(async () => { const x = draft && dirty ? await save() : d.id ?? (await save()); await post(`/documents/${x}/${a}`, { facts: a === 'finish' && two ? facts : {} }); onClose(); }, 'Done');
  const next = two && draft ? 'send' : 'finish', here = boot.shops.map((s: Any) => s.id);
  const canFinish = kind === 'transfer' && d.status === 'sent' ? here.includes(d.to_shop_id) : here.includes(d.shop_id);
  const active = (draft || (d.status === 'sent' && two)) && can(perm) && canFinish;
  const warn = next === 'send' ? (kind === 'transfer' ? 'The goods will leave this shop’s stock now.' : 'The order will be marked as sent. Stock changes when it arrives.') : count ? (d.full_count ? 'Everything that is not in the list will be set to zero.' : 'Stock will be corrected to the counted quantities.') : price ? 'The new prices apply at once.' : 'Stock will change. This cannot be undone.';
  const showFact = two && d.status !== 'draft' && d.status !== 'cancelled', known = new Map(cat.products.map((p) => [p.id, p]));
  const sum = d.items.reduce((s: number, i: Any) => s + (showFact ? Number(facts[i.product_id]) || 0 : Number(count ? i.fact_qty : i.qty) || 0) * ((cost ? i.supply : i.retail) || 0), 0);
  return <Modal wide title={`${t(label)}${d.number ? ` #${d.number}` : ''}`} onClose={onClose} footer={<>
    {(draft ? !!d.id : d.status === 'sent' && here.includes(d.shop_id)) && can(perm) && <button className="btn" disabled={busy} onClick={() => setAsk('cancel')}>{t('Cancel the document')}</button>}
    {edit && <button className="btn" disabled={busy || !dirty} onClick={() => act(async () => { await pull(await save()); }, 'Draft saved')}>{t('Save draft')}</button>}
    {active && <button className="btn primary" disabled={busy || (!d.items.length && !d.full_count)} onClick={() => setAsk(next)}>{t(draft ? go : 'Receive into stock')}</button>}</>}>
    <p><Badge s={d.status} /> {d.created_at && dateTime(d.created_at)}{d.finished_at && ` → ${dateTime(d.finished_at)}`}</p>
    <fieldset className="form" disabled={!edit}>
      <Field label={t(kind === 'transfer' ? 'From shop' : 'Shop')}><Select value={d.shop_id} disabled={!!d.id || d.items.length > 0 || boot.shops.length < 2} options={boot.all_shops} onChange={(shop_id) => change({ shop_id })} /></Field>
      {kind === 'transfer' && <Field label={t('To shop')}><Select value={d.to_shop_id} empty={t('Choose')} options={boot.all_shops.filter((s: Any) => s.id !== d.shop_id)} onChange={(to_shop_id) => change({ to_shop_id })} /></Field>}
      {['import', 'order', 'order_return'].includes(kind) && <Field label={t('Supplier')}><Select value={d.supplier_id} empty={t('Choose')} options={boot.suppliers} onChange={(supplier_id) => change({ supplier_id })} /></Field>}
      {kind === 'writeoff' && <Field label={t('Reason')}><Text list="reasons" value={d.reason} onChange={(reason) => change({ reason })} /><datalist id="reasons">{['Damaged', 'Lost or stolen', 'Expired', 'Own use'].map((r) => <option key={r} value={t(r)} />)}</datalist></Field>}
      <Field label={t('Comment')}><Text value={d.comment} onChange={(comment) => change({ comment })} /></Field>
      {count && <div className="checks"><Check label={t('Full count: anything not listed is missing')} value={d.full_count} onChange={(v) => change({ full_count: v ? 1 : 0 })} /></div>}
    </fieldset>
    {edit && (cat.error ? <Loading error={cat.error} retry={cat.reload} /> : <ProductSearch autoFocus products={cat.products} filter={(p) => price || p.type === 'product'} onPick={add} />)}
    {edit && price && d.items.length > 0 && <div className="row wrap"><Select aria-label={t('Change prices')} value={mode.kind} onChange={(k) => setMode({ ...mode, kind: k })} options={[{ id: 'percent', name: t('Change by, %') }, ...(cost ? [{ id: 'markup', name: t('Markup on supply price, %') }] : []), { id: 'fixed', name: t('Set one price') }]} /><Text inputMode="decimal" aria-label={t('Value')} value={mode.v} onChange={(v) => setMode({ ...mode, v: v.replace(',', '.').replace(/[^\d.-]/g, '') })} /><button className="btn" disabled={!Number.isFinite(parseFloat(mode.v))} onClick={() => { const v = parseFloat(mode.v); change({ items: d.items.map((i: Any) => ({ ...i, retail: Math.max(0, mode.kind === 'fixed' ? Math.round(v) : Math.round(((mode.kind === 'markup' ? i.supply || 0 : i.was ?? known.get(i.product_id)?.retail ?? i.retail) * (1 + v / 100)) / 100) * 100) })) }); }}>{t('Apply to all')}</button></div>}
    {d.items.length > 0 && <div className="table-wrap"><table className="edit"><thead><tr><th>{t('Product')}</th>{count && <th className="r">{t('Expected')}</th>}{!price && <th className="r">{t(count ? 'Counted' : showFact ? 'Sent' : 'Quantity')}</th>}{showFact && <th className="r">{t('Received')}</th>}{count && <th className="r">{t('Difference')}</th>}{['import', 'order'].includes(kind) && cost && <th className="r">{t('Supply price')}</th>}{price && <th className="r">{t('Price now')}</th>}{['import', 'order', 'repricing'].includes(kind) && <th className="r">{t(price ? 'New price' : 'Price')}</th>}{edit && <th />}</tr></thead>
      <tbody>{d.items.map((i: Any) => { const p = known.get(i.product_id); return <tr key={i.product_id}><td>{i.name}<small>{i.barcode}</small></td>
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

function Suppliers() {
  const { boot, can, reload, shop } = useApp(), { data, error, reload: pull } = useLoad<Any[]>('/suppliers'), [edit, setEdit] = useState<Any | null>(null), [pay, setPay] = useState<Any | null>(null), { act, busy } = useAct();
  const tills = boot.cashboxes.filter((c: Any) => c.shop_id === shop);
  if (!data) return <Loading error={error} retry={pull} />;
  return <><button className="btn" onClick={() => setEdit({})}><Plus size={16} aria-hidden />{t('New supplier')}</button>
    <Table rows={data} empty={t('No suppliers yet')} onRow={setEdit} cols={[{ key: 'name', label: t('Name') }, { key: 'phone', label: t('Phone'), render: (s) => s.phone || '—' }, { key: 'received', label: t('Goods received'), right: true, render: (s) => num(s.received) }, { key: 'paid', label: t('Paid'), right: true, render: (s) => num(s.paid) }, { key: 'owed', label: t('We owe'), right: true, render: (s) => <b className={s.owed > 0 ? 'neg' : ''}>{num(s.owed)}</b> },
      ...(can('finance.edit') ? [{ key: 'x', label: '', right: true, render: (s: Any) => <button className="btn" onClick={(e) => { e.stopPropagation(); setPay({ supplier: s, amount: Math.max(0, s.owed) || '', cashbox_id: tills[0]?.id, payment_type_id: boot.payment_types[0].id }); }}>{t('Pay')}</button> }] : [])]} />
    {edit && <Modal title={edit.id ? t('Supplier') : t('New supplier')} onClose={() => setEdit(null)} footer={<button className="btn primary" disabled={busy} onClick={() => act(async () => { await post('/lists/suppliers', { id: edit.id, name: edit.name ?? '', phone: edit.phone ?? '', note: edit.note ?? '' }); setEdit(null); await pull(); await reload(); }, 'Saved')}>{t('Save')}</button>}><Field label={t('Name')}><Text autoFocus value={edit.name} onChange={(name) => setEdit({ ...edit, name })} /></Field><Field label={t('Phone')}><Text type="tel" value={edit.phone} onChange={(phone) => setEdit({ ...edit, phone })} /></Field><Field label={t('Note')}><Text value={edit.note} onChange={(note) => setEdit({ ...edit, note })} /></Field></Modal>}
    {pay && <Modal title={`${t('Pay')}: ${pay.supplier.name}`} onClose={() => setPay(null)} footer={<button className="btn primary" disabled={busy || !pay.amount} onClick={() => act(async () => { await post('/money', { kind: 'supplier_pay', supplier_id: pay.supplier.id, amount: pay.amount, cashbox_id: pay.cashbox_id, payment_type_id: pay.payment_type_id }); setPay(null); await pull(); }, 'Payment recorded')}>{t('Record the payment')}</button>}><Field label={t('Amount')}><Money autoFocus value={pay.amount} onChange={(amount) => setPay({ ...pay, amount })} /></Field><Field label={t('Till')}><Select value={pay.cashbox_id} options={tills} onChange={(cashbox_id) => setPay({ ...pay, cashbox_id })} /></Field><Field label={t('Payment type')}><Select value={pay.payment_type_id} options={boot.payment_types.map((p: Any) => ({ ...p, name: t(p.name) }))} onChange={(payment_type_id) => setPay({ ...pay, payment_type_id })} /></Field></Modal>}</>;
}
