import { useEffect, useState } from 'react';
import { FileText, FileUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { t } from './i18n.ts';
import { link, dateTime, day, del, localDay, num, post, qs, readDocument, type Any } from './lib.ts';
import { Badge, Check, Chips, Empty, Field, Loading, Modal, Money, Page, SearchBox, Select, Table, Tabs, Text, useAct, useApp, useLoad } from './ui.tsx';
import { Dot } from './charts.tsx';
import { ReceiptView } from './sales.tsx';

export function Customers() {
  const { can } = useApp(), [tab, setTab] = useState('list'), [q, setQ] = useState(''), [s, setS] = useState(''), [open, setOpen] = useState<string | null>(null), [add, setAdd] = useState(false);
  useEffect(() => { const i = setTimeout(() => setS(q), 250); return () => clearTimeout(i); }, [q]);
  const { data, error, reload } = useLoad<Any[]>(`/customers${qs({ q: s })}`);
  return <Page title={t('Customers')} actions={can('customers.edit') && <button className="btn primary" onClick={() => setAdd(true)}><Plus size={16} aria-hidden />{t('New customer')}</button>}>
    {can('debts.manage') && <Tabs value={tab} onChange={setTab} items={[['list', t('All customers')], ['debts', t('Debts')]]} />}
    {tab === 'debts' ? <Debts /> : <><div className="filters"><SearchBox value={q} onChange={setQ} placeholder={t('Name, phone or card')} /></div>
      {!data ? <Loading error={error} retry={reload} /> : <Table rows={data} onRow={(c) => setOpen(c.id)} empty={s ? t('Nothing found') : t('No customers yet')} cols={[{ key: 'name', label: t('Name') }, { key: 'phone', label: t('Phone') }, { key: 'tags', label: t('Tags'), render: (c) => c.tags.join(', ') || '—' }, { key: 'visits', label: t('Purchases'), right: true, render: (c) => num(c.visits) }, { key: 'last', label: t('Last visit'), render: (c) => day(c.last) }, { key: 'spent', label: t('Total spent'), right: true, render: (c) => num(c.spent) }, { key: 'cashback', label: t('Cashback'), right: true, render: (c) => num(c.cashback) }, { key: 'debt', label: t('Debt'), right: true, render: (c) => <b className={c.debt > 0 ? 'neg' : ''}>{num(c.debt)}</b> }]} />}</>}
    {add && <CustomerForm initial={{}} onClose={() => setAdd(false)} onSaved={async (id) => { setAdd(false); await reload(); setOpen(id); }} />}
    {open && <Profile id={open} onClose={() => { setOpen(null); void reload(); }} />}
  </Page>;
}
export function CustomerForm({ initial, onClose, onSaved, onFiles }: { onFiles?: () => void; initial: Any; onClose: () => void; onSaved: (id: string) => Promise<void> }) {
  const { boot, shop, toast } = useApp(), [fresh, setFresh] = useState<{ name: string; data: string }[]>([]), [files, setFiles] = useState<Any[]>(initial.files ?? []), [d, setD] = useState<Any>({ ...initial, tagText: (initial.tags ?? []).join(', ') }), { act, busy } = useAct(), set = (x: Any) => setD({ ...d, ...x });
  const count = files.length + fresh.length;
  // For a saved customer a file goes up at once; for a new one it waits until there is a customer to attach it to.
  const pick = (list: FileList | null) => act(async () => {
    for (const f of [...(list ?? [])].slice(0, 5 - count)) {
      const x = await readDocument(f);
      if (!d.id) setFresh((all) => [...all, x]);
      else { const r = await post(`/customers/${d.id}/files`, x); setFiles((all) => [...all, { id: r.id, name: x.name }]); onFiles?.(); }
    }
  });
  const save = () => act(async () => {
    const r = await post('/customers', { ...d, tags: d.tagText.split(',').map((x: string) => x.trim()).filter(Boolean), shop_id: shop });
    // The customer is already saved, so a failed file must not keep the form open and create them twice.
    for (const x of fresh) await post(`/customers/${r.id}/files`, x).catch((e) => toast(t(e.message), true));
    await onSaved(r.id);
  }, 'Saved');
  return <Modal title={d.id ? t('Edit') : t('New customer')} onClose={onClose} footer={<button className="btn primary" disabled={busy} onClick={save}>{t('Save')}</button>}>
    <Field label={t('Name')}><Text autoFocus value={d.name} onChange={(name) => set({ name })} /></Field><Field label={t('Phone')}><Text type="tel" value={d.phone} onChange={(phone) => set({ phone })} placeholder="+998" /></Field>
    <div className="row"><Field label={t('Date of birth')}><Text type="date" max={localDay()} value={d.birth_date} onChange={(birth_date) => set({ birth_date })} /></Field><Field label={t('Gender')}><Select value={d.gender} empty="—" options={[{ id: 'f', name: t('Female') }, { id: 'm', name: t('Male') }]} onChange={(gender) => set({ gender })} /></Field></div>
    <div className="field"><span>{t('Passport or ID copy')}</span>
      {count > 0 && <ul className="plain">
        {files.map((x) => <li className="row" key={x.id}><FileText size={18} aria-hidden /><a className="grow" href={link(`/customer-files/${x.id}`)} target="_blank" rel="noreferrer">{x.name}</a><button type="button" className="icon" aria-label={`${t('Delete the file')}: ${x.name}`} disabled={busy} onClick={() => { if (confirm(t('Delete the file?'))) void act(async () => { await del(`/customer-files/${x.id}`); setFiles((all) => all.filter((y) => y.id !== x.id)); onFiles?.(); }); }}><Trash2 size={18} /></button></li>)}
        {fresh.map((x, i) => <li className="row" key={i}><FileText size={18} aria-hidden /><span className="grow">{x.name}</span><button type="button" className="icon" aria-label={`${t('Remove')}: ${x.name}`} onClick={() => setFresh(fresh.filter((y) => y !== x))}><Trash2 size={18} /></button></li>)}
      </ul>}
      {count < 5 && <label className="drop"><FileUp size={30} aria-hidden /><b>{t('Add a file')}</b><span>{t('Photo or PDF, up to 5 MB')}</span><input type="file" accept="image/*,application/pdf,.pdf" multiple disabled={busy} aria-label={t('Passport or ID copy')} onChange={(e) => { const el = e.target; void pick(el.files).then(() => { el.value = ''; }); }} /></label>}</div>
    <Field label={t('Tags, separated by commas')}><Text value={d.tagText} onChange={(tagText) => set({ tagText })} /></Field>
    <Field label={t('Loyalty programme')}><Select value={d.loyalty_id} empty={d.id ? t('None') : t('Default')} options={boot.loyalty} onChange={(loyalty_id) => set({ loyalty_id })} /></Field>
  </Modal>;
}
function Profile({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useApp(), { data: c, error, reload } = useLoad(`/customers/${id}`), [edit, setEdit] = useState(false), [note, setNote] = useState(''), [imp, setImp] = useState(false), [receipt, setReceipt] = useState<string | null>(null), { act, busy } = useAct();
  if (!c) return <Modal title={t('Customer')} onClose={onClose}><Loading error={error} retry={reload} /></Modal>;
  if (edit) return <CustomerForm initial={c} onFiles={() => void reload()} onClose={() => setEdit(false)} onSaved={async () => { await reload(); setEdit(false); }} />;
  const debt = c.debts.reduce((s: number, d: Any) => s + d.left, 0), stat = (l: string, v: any) => <div><dt>{l}</dt><dd>{v}</dd></div>;
  return <Modal wide title={c.name} onClose={onClose} footer={can('customers.edit') && <button className="btn" onClick={() => setEdit(true)}><Pencil size={16} aria-hidden />{t('Edit')}</button>}>
    <p>{[c.phone, c.birth_date && `${t('Date of birth')} ${day(c.birth_date)}`, `${t('Card')} ${c.card_code}`].filter(Boolean).join(' · ')}</p>{c.tags.length > 0 && <p>{c.tags.map((x: string) => <span className="badge" key={x}>{x}</span>)}</p>}
    {c.files.length > 0 && <p>{t('Passport or ID copy')}: {c.files.map((x: Any) => <a className="badge" key={x.id} href={link(`/customer-files/${x.id}`)} target="_blank" rel="noreferrer">{x.name}</a>)}</p>}
    <dl className="stats">{stat(t('Total spent'), num(c.spent))}{stat(t('Purchases'), num(c.stats.visits ?? 0))}{stat(t('Average receipt'), c.stats.visits ? num(Math.round(c.spent / c.stats.visits)) : '—')}{stat(t('Last visit'), day(c.stats.last))}{stat(t('Cashback'), num(c.cashback))}{stat(t('Debt'), num(debt))}{stat(c.loyalty.name || t('Loyalty programme'), `${c.loyalty.percent}%`)}</dl>
    {c.favourites.length > 0 && <p>{t('Buys most often')}: {c.favourites.map((f: Any) => f.name).join(', ')}</p>}
    <h3>{t('Purchases')}</h3><Table rows={c.orders} empty={t('No purchases yet')} onRow={can('sales.history') || can('sales.return') ? (o) => setReceipt(o.id) : undefined} cols={[{ key: 'number', label: '№', render: (o) => `#${o.number}` }, { key: 'at', label: t('Date'), render: (o) => dateTime(o.at) }, { key: 'type', label: t('Type'), render: (o) => <Badge s={o.type} /> }, { key: 'shop', label: t('Shop') }, { key: 'total', label: t('Total'), right: true, render: (o) => num(o.total) }]} />
    <h3>{t('Notes')}</h3>{can('customers.edit') && <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void act(async () => { await post(`/customers/${id}/notes`, { text: note, important: imp }); setNote(''); setImp(false); await reload(); }); }}><Text className="grow" aria-label={t('Note')} value={note} onChange={setNote} /><Check label={t('Important')} value={imp} onChange={setImp} /><button className="btn" disabled={!note.trim() || busy}>{t('Add')}</button></form>}
    <ul className="plain">{c.notes.map((n: Any) => <li key={n.id}>{!!n.important && <span className="badge RETURN">{t('Important')}</span>} {n.text}<small> {n.user} · {dateTime(n.at)}</small></li>)}</ul>
    {receipt && <ReceiptView id={receipt} onClose={() => setReceipt(null)} />}
  </Modal>;
}
function Debts() {
  const { shop, boot } = useApp(), [tab, setTab] = useState('debts'), [show, setShow] = useState('open'), [q, setQ] = useState('');
  const { data, error, reload } = useLoad<Any[]>(`/debts${qs({ shop })}`), back = useLoad<Any[]>(`/debts/repayments${qs({ shop })}`), [pay, setPay] = useState<Any | null>(null), { act, busy } = useAct();
  const tills = boot.cashboxes.filter((c: Any) => c.shop_id === shop), today = localDay(), soon = localDay(Date.now() + 3 * 86_400_000);
  if (!data) return <Loading error={error} retry={reload} />;
  const late = (d: Any) => d.left > 0 && !!d.due_date && d.due_date < today;
  const kinds: Record<string, (d: Any) => boolean> = { all: () => true, late, open: (d) => d.left > 0, paid: (d) => d.left <= 0 }, many = (k: string) => data.filter(kinds[k]!).length;
  const hit = (x: Any) => `${x.customer} ${x.phone ?? ''} ${x.number ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()), rows = data.filter((d) => kinds[show]!(d) && hit(d));
  const owe = new Map<string, { id: string; name: string; sum: number }>();
  for (const d of data) if (d.left > 0) { const o = owe.get(d.customer_id) ?? { id: d.customer_id, name: d.customer, sum: 0 }; o.sum += d.left; owe.set(d.customer_id, o); }
  const start = (x: Any) => setPay({ ...x, till: tills[0]?.id, type: boot.payment_types[0].id });
  return <>
    <div className="page-head"><Chips label={t('Show')} value={tab} onChange={setTab} items={[['debts', t('Debts')], ['back', t('Repayments')]]} /><button className="btn" disabled={!owe.size} onClick={() => { const o = [...owe.values()][0]!; start({ all: true, customer_id: o.id, max: o.sum, sum: '' }); }}><Plus size={16} aria-hidden />{t('Pay several debts')}</button></div>
    <div className="filters"><SearchBox value={q} onChange={setQ} placeholder={t('Customer or phone')} />{tab === 'debts' && <Chips label={t('Show')} value={show} onChange={setShow} items={[['all', `${t('All')} (${data.length})`], ['late', `${t('Overdue')} (${many('late')})`], ['open', `${t('Unpaid')} (${many('open')})`], ['paid', `${t('Paid')} (${many('paid')})`]]} />}</div>
    {tab === 'debts' ? (!rows.length ? <Empty>{t(data.length ? 'Nothing found' : 'No debts')}</Empty> : <ul className="feed card-list">{rows.map((d) => <li key={d.id}><button disabled={d.left <= 0} onClick={() => start({ ...d, max: d.left, sum: d.left })}>
      <span className="a"><span><Dot color={d.left <= 0 ? '#0f8a5f' : late(d) ? '#d02b2b' : d.due_date && d.due_date <= soon ? '#e08a00' : '#7b8596'} /><b className="price">{num(d.left > 0 ? d.left : d.amount)} UZS</b> <small className={late(d) ? 'neg' : ''}>{t(d.left <= 0 ? 'Paid' : late(d) ? 'Overdue' : 'Unpaid')}</small></span><b>{d.customer}</b></span>
      <span className="b"><span>{d.due_date ? `${t('until')} ${day(d.due_date)}` : t('No due date')}{d.paid > 0 && d.left > 0 && ` · ${t('Repaid')} ${num(d.paid)}`}</span><span>{d.number ? `#${d.number} · ` : ''}{d.shop}</span></span></button></li>)}</ul>)
      : !back.data ? <Loading error={back.error} retry={back.reload} /> : !back.data.filter(hit).length ? <Empty>{t('No repayments yet')}</Empty> : <ul className="feed card-list">{back.data.filter(hit).map((x) => <li key={x.id}><div><span className="a"><b className="price">{num(x.amount)} UZS</b><b>{x.customer}</b></span><span className="b"><span>{dateTime(x.at)} · {t(x.payment)}</span><span>{x.user} · {x.shop}</span></span></div></li>)}</ul>}
    {pay && <Modal title={pay.all ? t('Pay several debts') : `${t('Take a repayment')}: ${pay.customer}`} onClose={() => setPay(null)} footer={<button className="btn primary" disabled={busy || !pay.sum || !pay.till} onClick={() => act(async () => { await post('/debts/repay', { [pay.all ? 'customer_id' : 'debt_id']: pay.all ? pay.customer_id : pay.id, amount: pay.sum, cashbox_id: pay.till, payment_type_id: pay.type }); setPay(null); await reload(); await back.reload(); }, 'Payment recorded')}>{t('Record the payment')}</button>}>
      {pay.all && <><p>{t('One payment covers all debts of a customer in this shop, the earliest due date first.')}</p><Field label={t('Customer')}><Select value={pay.customer_id} options={[...owe.values()]} onChange={(id) => setPay({ ...pay, customer_id: id, max: owe.get(id)!.sum, sum: '' })} /></Field></>}
      <Field label={t('Amount')} hint={`${t('Left to pay')}: ${num(pay.max)}`}><Money autoFocus value={pay.sum} onChange={(v) => setPay({ ...pay, sum: v === '' ? '' : Math.min(v, pay.max) })} /></Field>{pay.sum !== pay.max && <button className="link" onClick={() => setPay({ ...pay, sum: pay.max })}>{t('Pay everything')}</button>}<Field label={t('Till')}><Select value={pay.till} options={tills} onChange={(till) => setPay({ ...pay, till })} /></Field><Field label={t('Payment type')}><Select value={pay.type} options={boot.payment_types.map((p: Any) => ({ ...p, name: t(p.name) }))} onChange={(type) => setPay({ ...pay, type })} /></Field></Modal>}</>;
}
