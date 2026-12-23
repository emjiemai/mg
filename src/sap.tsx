import { useEffect, useState } from 'react';
import { Download, RefreshCw, Scale, Send } from 'lucide-react';
import { t } from './i18n.ts';
import { dateTime, num, post, type Any } from './lib.ts';
import { Chips, Confirm, Empty, Field, Loading, Modal, Page, Qty, SearchBox, Select, Table, Tabs, Text, matches, useAct, useApp, useLoad, words } from './ui.tsx';

const STATE: Record<string, string> = { waiting: 'Waiting', failed: 'Needs attention', done: 'In SAP', skipped: 'Entered by hand' };
export const SapBadge = ({ s, n }: { s: string; n?: string | null }) => <span className={`badge sap-${s}`}>{t(STATE[s]!)}{n ? ` ${n}` : ''}</span>;
const WHAT: Record<string, string> = { SALE: 'Sale', RETURN: 'Return', EXCHANGE: 'Exchange', import: 'Import', order: 'Purchase order', order_return: 'Return to supplier', transfer: 'Transfer', writeoff: 'Write-off', stocktaking: 'Stocktaking', debt_repay: 'Debt repaid', income: 'Income', expense: 'Expense', supplier_pay: 'Paid to supplier', collection: 'Cash collected', transfer_out: 'Move money', gift_sale: 'Gift card sold' };
const what = (x: Any) => { if (x.kind === 'shift') return `${t('Shift difference')} ${num(Number(x.label))}`; const [k, v] = x.label.split(' '); return `${t(WHAT[k] ?? k)} ${v?.startsWith('#') ? v : num(Number(v))}`; };
const ACCOUNTS: [string, string, string][] = [
  ['cashback', 'Cashback', 'Where cashback spent by customers is booked'], ['gift', 'Gift cards', 'Money received for cards that are not spent yet'], ['clearing', 'Exchanges', 'A clearing account. It always returns to zero.'],
  ['collection', 'Cash collected', 'Where cash goes when it is taken from the till'], ['shift', 'Shift difference', 'Missing or extra cash when a shift is closed'], ['stock', 'Stock differences', 'Write-offs, stocktaking and imports without a supplier'],
];

export function SapPage() {
  const { data, error, reload } = useLoad('/sap'), [tab, setTab] = useState('queue'), { act, busy } = useAct(), [off, setOff] = useState(false), { reload: boot } = useApp();
  const waiting = data?.counts.waiting > 0;
  useEffect(() => { if (!waiting) return; const i = setInterval(() => void reload(), 5000); return () => clearInterval(i); }, [waiting, reload]);
  if (!data) return <Page title="SAP"><Loading error={error} retry={reload} /></Page>;
  const turn = (on: boolean) => act(async () => { await post('/sap/config', { on }); setOff(false); await reload(); await boot(); }, 'Saved');
  return <Page title="SAP" actions={data.on ? <button className="btn" onClick={() => setOff(true)}>{t('Switch off')}</button> : data.connected && <button className="btn primary" disabled={busy} onClick={() => turn(true)}>{t('Switch on')}</button>}>
    {data.practice && <p className="note">{t('This is a pretend SAP for practice. Nothing goes to a real company.')}</p>}
    {!data.connected && <p className="note bad">{t('SAP is not connected yet. Add SAP_URL, SAP_COMPANY, SAP_USER and SAP_PASSWORD to the server settings and restart it.')}</p>}
    {data.connected && !data.on && <p className="note">{t('Sending is switched off. Fill in the codes first, then switch it on. Only records made after that go to SAP.')}</p>}
    <Tabs value={tab} onChange={setTab} items={[['queue', t('Queue')], ['codes', t('SAP codes')], ['accounts', t('Accounts and VAT')], ['tools', t('Products and stock')]]} />
    {tab === 'queue' && <Queue data={data} reload={reload} />}
    {tab === 'codes' && <Codes />}
    {tab === 'accounts' && <Accounts data={data} reload={reload} />}
    {tab === 'tools' && <Tools connected={data.connected} />}
    {off && <Confirm text={t('Switch off sending? Sales made while it is off will never go to SAP.')} yes={t('Switch off')} onClose={() => setOff(false)} onYes={() => void turn(false)} />}
  </Page>;
}

function Queue({ data, reload }: { data: Any; reload: () => Promise<void> }) {
  const [show, setShow] = useState('all'), [one, setOne] = useState<Any | null>(null), { act, busy } = useAct(), k = data.counts, rows = data.queue.filter((x: Any) => show === 'all' || x.status === show);
  const send = (id?: number) => act(async () => { await post('/sap/send', { id }); setOne(null); await reload(); });
  return <>
    <div className="page-head"><Chips label={t('Show')} value={show} onChange={setShow} items={[['all', t('All')], ['failed', `${t('Needs attention')} (${num(k.failed)})`], ['waiting', `${t('Waiting')} (${num(k.waiting)})`], ['done', `${t('In SAP')} (${num(k.done)})`]]} />
      <button className="btn" disabled={busy || !data.on || !data.connected || !(k.failed + k.waiting)} onClick={() => send()}><Send size={16} aria-hidden />{t('Send now')}</button></div>
    {data.last && <p className="hint">{t('Last sent')}: {dateTime(data.last)}</p>}
    {!rows.length ? <Empty>{t(show === 'failed' ? 'Everything is fine' : 'Nothing here yet')}</Empty> : <Table rows={rows} empty="" onRow={setOne} cols={[
      { key: 'label', label: t('Operation'), render: (x) => <>{what(x)}{x.error && x.status !== 'done' && <small className="neg">{t(x.error)}</small>}</> },
      { key: 'status', label: t('Status'), render: (x) => <SapBadge s={x.status} n={x.sap_num} /> }, { key: 'shop', label: t('Shop'), wide: true }, { key: 'user', label: t('Employee'), wide: true }, { key: 'created_at', label: t('Date'), wide: true, render: (x) => dateTime(x.created_at) }]} />}
    {one && <Modal title={what(one)} onClose={() => setOne(null)} footer={['failed', 'waiting'].includes(one.status) && <>{one.status === 'failed' && <button className="btn" disabled={busy} onClick={() => act(async () => { await post('/sap/skip', { id: one.id }); setOne(null); await reload(); }, 'Saved')}>{t('I entered it in SAP by hand')}</button>}<button className="btn primary" disabled={busy || !data.on} onClick={() => send(one.id)}>{t('Send again')}</button></>}>
      <p><SapBadge s={one.status} n={one.sap_num} /></p>{one.error && one.status !== 'done' && <p className="error">{t(one.error)}</p>}
      <p>{one.shop} · {one.user} · {dateTime(one.created_at)}{one.sent_at && <><br />{t('Sent to SAP')}: {dateTime(one.sent_at)}</>}</p>
    </Modal>}
  </>;
}

const LISTS: [string, string, [string, string][]][] = [
  ['products', 'Products', [['sap_code', 'Item code']]], ['shops', 'Shops', [['sap_code', 'Warehouse code'], ['sap_customer', 'Walk-in customer code']]], ['cashboxes', 'Tills', [['sap_account', 'Cash account']]],
  ['payment_types', 'Payment types', [['sap_account', 'Account']]], ['suppliers', 'Suppliers', [['sap_code', 'Supplier code']]], ['fin_categories', 'Income and expenses', [['sap_account', 'Account']]],
];
function Codes() {
  const { data, error, reload } = useLoad('/sap/codes'), [list, setList] = useState('products'), [q, setQ] = useState(''), [d, setD] = useState<Any | null>(null), { act, busy } = useAct();
  if (!data) return <Loading error={error} retry={reload} />;
  const [, , fields] = LISTS.find((l) => l[0] === list)!, w = words(q);
  // Optional: a till without its own account uses the one of the payment type, a shop without its own customer the common one.
  const must = (table: string, x: Any) => (table === 'cashboxes' ? true : !!(table === 'payment_types' || table === 'fin_categories' ? x.sap_account : x.sap_code));
  const empty = (table: string) => data[table].filter((x: Any) => !must(table, x)).length;
  return <>
    <p>{t('Copy these codes from SAP. A record whose code is missing waits here and does not stop the others.')}</p>
    <Chips label={t('Show')} value={list} onChange={(v) => { setList(v); setQ(''); }} items={LISTS.map(([k, l]) => [k, `${t(l)}${empty(k) ? ` (${t('missing')}: ${num(empty(k))})` : ''}`])} />
    {list === 'products' && <div className="filters"><SearchBox value={q} onChange={setQ} placeholder={t('Name, SKU or barcode')} /></div>}
    <Table rows={list === 'products' && w.length ? data.products.filter((p: Any) => matches(p, w)) : data[list]} empty={t('Nothing here yet')} onRow={(x) => setD({ ...x })} cols={[{ key: 'name', label: t('Name'), render: (x) => <>{list === 'payment_types' || list === 'fin_categories' ? t(x.name) : x.name}{x.shop && <small>{x.shop}</small>}</> }, ...fields.map(([key, l], i) => ({ key, label: t(l), render: (x: Any) => x[key] || (i === 0 && !must(list, x) ? <b className="neg">{t('missing')}</b> : '—') }))]} />
    {d && <Modal title={d.name} onClose={() => setD(null)} footer={<button className="btn primary" disabled={busy} onClick={() => act(async () => { await post('/sap/codes', { table: list, id: d.id, ...Object.fromEntries(fields.map(([k]) => [k, d[k] ?? ''])) }); setD(null); await reload(); }, 'Saved')}>{t('Save')}</button>}>
      {fields.map(([k, l], i) => <Field key={k} label={t(l)}><Text autoFocus={i === 0} value={d[k] ?? ''} onChange={(v) => setD({ ...d, [k]: v })} /></Field>)}</Modal>}
  </>;
}

function Accounts({ data, reload }: { data: Any; reload: () => Promise<void> }) {
  const [d, setD] = useState<Any>(data.config), { act, busy } = useAct();
  return <form className="card" onSubmit={(e) => { e.preventDefault(); void act(async () => { await post('/sap/config', { config: d }); await reload(); }, 'Saved'); }}>
    <div className="form">
      <Field label={t('Walk-in customer code')} hint={t('Sales without a debt go to this customer')}><Text value={d.walkin} onChange={(walkin) => setD({ ...d, walkin })} /></Field>
      <Field label={t('Price list number')} hint={t('It must contain prices with VAT')}><Qty value={d.pricelist} onChange={(v) => setD({ ...d, pricelist: v === '' ? '' : Math.round(v) })} /></Field>
      {data.vat.map((r: string) => <Field key={r} label={`${t('VAT group')}: ${r}%`}><Text value={d.vat[r] ?? ''} onChange={(v) => setD({ ...d, vat: { ...d.vat, [r]: v } })} /></Field>)}
      {ACCOUNTS.map(([k, l, h]) => <Field key={k} label={`${t('Account')}: ${t(l)}`} hint={t(h)}><Text value={d.accounts[k] ?? ''} onChange={(v) => setD({ ...d, accounts: { ...d.accounts, [k]: v } })} /></Field>)}
    </div>
    {!data.vat.length && <p>{t('VAT is not set. Enter the rate in Settings, Company.')}</p>}
    <button className="btn primary" disabled={busy}>{t('Save')}</button>
  </form>;
}

function Tools({ connected }: { connected: boolean }) {
  const { act, busy } = useAct(), { reload } = useApp(), [check, setCheck] = useState<Any | null>(null), [got, setGot] = useState<Any | null>(null), [diff, setDiff] = useState<Any | null>(null), [ask, setAsk] = useState(''), [nums, setNums] = useState<Any | null>(null), off = busy || !connected;
  return <div className="stack">
    <section className="card"><h2>{t('Connection')}</h2><p>{t('Signs in to SAP and checks that it has every field EMG pos uses.')}</p><button className="btn" disabled={off} onClick={() => act(async () => setCheck(await post('/sap/check')))}><RefreshCw size={16} aria-hidden />{t('Check the connection')}</button>
      {check && (check.missing.length ? <p className="error" role="status">{t('SAP does not have these fields')}: {check.missing.join(', ')}</p> : <p className="ok" role="status">{t('The connection works')}</p>)}</section>
    <section className="card"><h2>{t('Products from SAP')}</h2><p>{t('Loads names and prices from SAP. Products are matched by item code, then by barcode. Names and prices in EMG pos are replaced in all shops.')}</p><button className="btn" disabled={off} onClick={() => setAsk('products')}><Download size={16} aria-hidden />{t('Load products')}</button>
      {got && <p className="ok" role="status">{t('New products')}: {num(got.created)} · {t('Matched by barcode')}: {num(got.linked)} · {t('Prices changed')}: {num(got.prices)} · {t('Archived')}: {num(got.archived)} · {t('Left out: no price or switched off')}: {num(got.skipped)}</p>}</section>
    <section className="card"><h2>{t('Serial and batch numbers from SAP')}</h2><p>{t('Loads which products have serial or batch numbers and which numbers lie in each warehouse. The stock of these products becomes the same as in SAP.')}</p><button className="btn" disabled={off} onClick={() => setAsk('numbers')}><Download size={16} aria-hidden />{t('Load numbers')}</button>
      {nums && <><p className="ok" role="status">{t('Products with numbers')}: {num(nums.products)} · {t('Numbers in stock')}: {num(nums.numbers)} · {t('Products changed')}: {num(nums.changed)}</p>{nums.left.length > 0 && <p>{t('Not touched, because SAP does not have all their records yet or they are part of a bundle')}: {nums.left.join(', ')}</p>}</>}</section>
    <section className="card"><h2>{t('Compare stock')}</h2><p>{t('Shows products whose quantity in EMG pos and in SAP is different. Nothing is changed.')}</p><button className="btn" disabled={off} onClick={() => act(async () => setDiff(await post('/sap/compare')))}><Scale size={16} aria-hidden />{t('Compare')}</button>
      {diff && <>{diff.unsent > 0 && <p>{t('Records not in SAP yet')}: {num(diff.unsent)}. {t('They can explain a part of the differences.')}</p>}{diff.rows.length ? <Table rows={diff.rows} empty="" cols={[{ key: 'name', label: t('Product'), render: (r) => <>{r.name}<small>{r.item}</small></> }, { key: 'shop', label: t('Shop') }, { key: 'mg', label: 'EMG pos', right: true, render: (r) => num(r.mg) }, { key: 'sap', label: 'SAP', right: true, render: (r) => (r.sap === null ? t('not found') : num(r.sap)) }]} /> : <p className="ok" role="status">{t('No differences')}</p>}</>}</section>
    {ask === 'numbers' && <Confirm text={t('Replace the numbers and the stock of products with serial or batch numbers with those from SAP?')} yes={t('Load numbers')} onClose={() => setAsk('')} onYes={() => { setAsk(''); void act(async () => { setNums(await post('/sap/numbers')); }); }} />}
    {ask === 'products' && <Confirm text={t('Replace names and prices in all shops with those from SAP?')} yes={t('Load products')} onClose={() => setAsk('')} onYes={() => { setAsk(''); void act(async () => { setGot(await post('/sap/pull')); await reload(); }); }} />}
  </div>;
}
