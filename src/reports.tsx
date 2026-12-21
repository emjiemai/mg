import { useState } from 'react';
import { ChartColumn, ChartLine, ChartPie, Download, Plus, Store } from 'lucide-react';
import { t } from './i18n.ts';
import { dateTime, day, localDay, num, post, qs, type Any } from './lib.ts';
import { Field, Loading, Modal, Money, Page, Select, Table, Tabs, Text, useAct, useApp, useLoad } from './ui.tsx';
import { DateRange } from './sales.tsx';
import { NameList } from './products.tsx';
import { Chart, shopColor, type Kind, type Series } from './charts.tsx';
import { download } from './xlsx.ts';

const daysOf = (from: string, to: string) => { const out: string[] = []; for (let d = Date.parse(from); d <= Date.parse(to); d += 86_400_000) out.push(new Date(d).toISOString().slice(0, 10)); return out; };
function useRange(back = 0): [string, string, (a: string, b: string) => void] { const [r, set] = useState<[string, string]>([localDay(Date.now() - back * 86_400_000), localDay()]); return [r[0], r[1], (a, b) => set([a, b])]; }
/** One shop, or all shops together. */
function ShopPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { boot } = useApp();
  return boot.shops.length > 1 ? <Select aria-label={t('Shop')} value={value} options={boot.shops} empty={t('All shops')} onChange={onChange} /> : null;
}

export function Dashboard() {
  const { boot } = useApp(), [from, to, set] = useRange(6), [shop, setShop] = useState(''), { data: d, error, reload } = useLoad(`/dashboard${qs({ from, to, shop })}`);
  return <Page title={t('Dashboard')} actions={boot.shops.length > 1 && <label className="shop-pick"><Store size={18} aria-hidden /><ShopPick value={shop} onChange={setShop} /></label>}><div className="filters"><DateRange from={from} to={to} set={set} /></div>
    {!d ? <Loading error={error} retry={reload} /> : <>
      <ChartCard title={t('Net revenue')} total={d.now.net} keys={slots(from, to, d.hourly ? 'hour' : 'day', d.by_shop.map((x: Any) => x.k))} rows={d.by_shop} shops={boot.shops.filter((s: Any) => !shop || s.id === shop)} />
      <dl className="stats big">{([['Net revenue', 'net'], ['Gross profit', 'profit'], ['Receipts', 'receipts'], ['Average receipt', 'average'], ['Units sold', 'sold'], ['New customers', 'new_customers']] as const).filter(([, k]) => d.now[k] !== null).map(([l, k]) => { const a = d.now[k], b = d.before[k], p = b > 0 ? Math.round(((a - b) / b) * 100) : null; return <div key={k}><dt>{t(l)}</dt><dd>{num(a)}</dd><small className={!p ? '' : p < 0 ? 'neg' : 'pos-n'}>{p === null ? t('No earlier data') : `${p > 0 ? '+' : ''}${p}% ${t('to the previous period')}`}</small></div>; })}</dl>
      <div className="cards"><Rank title={t('Best sellers')} rows={d.top} /><Rank title={t('Sellers')} rows={d.sellers} /><Rank title={t('Payments')} rows={d.payments.map((p: Any) => ({ ...p, name: t(p.name) }))} />
        <section className="card"><h2>{t('Running low')}</h2>{d.low.length ? <ul className="rank">{d.low.map((x: Any, i: number) => <li key={i}><span className="cut">{x.name}<small> {x.shop}</small></span><b className="neg">{num(x.qty)}</b></li>)}</ul> : <p className="hint">{t('Nothing is running low')}</p>}{d.debt > 0 && <p>{t('Customers owe')}: <b>{num(d.debt)}</b></p>}</section></div></>}
  </Page>;
}
const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));
/** Every hour, day or month of the period, with or without sales. */
const slots = (from: string, to: string, group: string, used: string[]) => (group === 'hour' ? HOURS.filter((h) => (h >= '08' && h <= '22') || used.includes(h)) : group === 'month' ? [...new Set(daysOf(from, to).map((d) => d.slice(0, 7)))] : daysOf(from, to));
function ChartCard({ title, total, keys, rows, shops }: { title: string; total: number; keys: string[]; rows: { k: string; shop_id: string; v: number }[]; shops: Any[] }) {
  const { boot } = useApp(), [kind, setKind] = useState<Kind>('line'), by = new Map(rows.map((x) => [`${x.shop_id} ${x.k}`, x.v]));
  const series: Series[] = shops.map((s) => ({ id: s.id, name: s.name, color: shopColor(boot, s.id), values: keys.map((k) => by.get(`${s.id} ${k}`) ?? 0) }));
  const names = keys.map((k) => (k.length === 2 ? `${k}:00` : k)), kinds = [['line', t('Lines'), ChartLine], ['bar', t('Bars'), ChartColumn], ...(shops.length > 1 ? [['pie', t('Shares'), ChartPie]] : [])] as [Kind, string, any][];
  return <section className="card"><header className="chart-head"><div><h2>{title}</h2><b>{num(total)}</b></div><div className="kinds" role="group" aria-label={t('Chart type')}>{kinds.map(([k, l, I]) => <button key={k} aria-pressed={k === kind} aria-label={l} title={l} onClick={() => setKind(k)}><I size={18} /></button>)}</div></header>
    <Chart kind={shops.length < 2 && kind === 'pie' ? 'line' : kind} keys={names} series={series} title={title} /></section>;
}
/** The summary report as a chart. Every figure can be put on it. */
function SummaryChart({ data, from, to, group, shop }: { data: Any; from: string; to: string; group: string; shop: string }) {
  const { boot } = useApp(), cards = data.columns.filter((c: Any) => c.sum) as Any[], [pick, setPick] = useState('net'), cur = cards.find((c) => c.key === pick) ?? cards[0]!;
  const rows = data.rows.map((x: Any) => ({ k: group === 'hour' ? x.period.slice(0, 2) : x.period, shop_id: x.shop_id, v: x[cur.key] ?? 0 }));
  return <><div className="metrics">{cards.map((c) => <button key={c.key} aria-pressed={c === cur} onClick={() => setPick(c.key)}><small>{t(c.label)}</small><b>{num(data.totals[c.key])}</b></button>)}</div>
    <ChartCard title={t(cur.label)} total={data.totals[cur.key]} keys={slots(from, to, group, rows.map((x: Any) => x.k))} rows={rows} shops={boot.shops.filter((s: Any) => !shop || s.id === shop)} /></>;
}
function Rank({ title, rows }: { title: string; rows: Any[] }) {
  const max = Math.max(...rows.map((r) => r.v), 1);
  return <section className="card"><h2>{title}</h2>{rows.length ? <ul className="rank">{rows.map((r, i) => <li key={i} style={{ '--w': `${Math.max(0, (r.v / max) * 100)}%` } as any}><span className="cut">{r.name}</span><b>{num(r.v)}</b></li>)}</ul> : <p className="hint">{t('No sales in this period')}</p>}</section>;
}

// Names typed by people are shown as they are.
const OWN = new Set(['name', 'customer', 'shop', 'to_shop', 'supplier', 'brand', 'sku', 'barcode', 'phone', 'comment', 'user', 'cashier', 'seller', 'number']);
const show = (c: Any, v: any) => (/^\d{4}-\d\d-\d\d$/.test(v) ? day(v) : v == null || v === '' ? '—' : c.type === 'date' ? dateTime(v) : c.type === 'pct' ? `${num(v)}%` : c.type ? num(v) : typeof v === 'string' && !OWN.has(c.key) ? t(v) : v);
export function Reports() {
  const { boot, shop: cur, can } = useApp(), [name, setName] = useState('summary'), [from, to, set] = useRange(6), [shop, setShop] = useState(cur), [group, setGroup] = useState('day'), [look, setLook] = useState('chart');
  const { data, error, reload } = useLoad(`/reports/${name}${qs({ from, to, shop, group: name === 'summary' ? group : '' })}`);
  const list = boot.reports.filter((r: Any) => r.key !== 'pnl' || can('products.cost')), sections = [...new Set(list.map((r: Any) => r.section))] as string[], title = list.find((r: Any) => r.key === name)?.title;
  return <Page title={t('Reports')} actions={<button className="btn" disabled={!data?.rows.length} onClick={() => download(`${name}_${from}_${to}`, [data.columns.map((c: Any) => t(c.label)), ...data.rows.map((r: Any) => data.columns.map((c: Any) => (c.type === 'date' || typeof r[c.key] === 'string' ? show(c, r[c.key]) : r[c.key])))])}><Download size={16} aria-hidden />Excel</button>}>
    <div className="filters"><select aria-label={t('Report')} className="report-pick" value={name} onChange={(e) => setName(e.target.value)}>{sections.map((s) => <optgroup key={s} label={t(s)}>{list.filter((r: Any) => r.section === s).map((r: Any) => <option key={r.key} value={r.key}>{t(r.title)}</option>)}</optgroup>)}</select><DateRange from={from} to={to} set={set} /><ShopPick value={shop} onChange={setShop} />{name === 'summary' && <Select aria-label={t('Group by')} value={group} onChange={setGroup} options={[{ id: 'day', name: t('By day') }, { id: 'month', name: t('By month') }, { id: 'hour', name: t('By hour') }]} />}</div>
    {name === 'summary' && <Tabs value={look} onChange={setLook} items={[['chart', t('Chart')], ['table', t('Table view')]]} />}
    {!data || data.title !== title ? <Loading error={error} retry={reload} /> : name === 'pnl' ? <dl className="totals pnl">{data.rows.map((r: Any, i: number) => <div key={i} className={r.bold ? 'strong' : ''}><dt>{t(r.row)}</dt><dd className={r.amount < 0 ? 'neg' : ''}>{num(r.amount)}</dd></div>)}</dl>
      : name === 'summary' && look === 'chart' ? <SummaryChart data={data} from={from} to={to} group={/^\d\d:/.test(data.rows[0]?.period) ? 'hour' : data.rows[0]?.period.length === 7 ? 'month' : 'day'} shop={shop} />
      : <Table rows={data.rows} empty={t('No data for this period')} foot={data.totals && Object.keys(data.totals).length ? data.totals : undefined} cols={data.columns.map((c: Any) => ({ key: c.key, label: t(c.label), right: !!c.type && c.type !== 'date', render: (r: Any) => show(c, r[c.key]) }))} />}
  </Page>;
}

export function Finance() {
  const { boot, can, shop } = useApp(), [tab, setTab] = useState('ops'), [from, to, set] = useRange(6), { data, error, reload } = useLoad(`/money${qs({ from, to, shop })}`), [d, setD] = useState<Any | null>(null), { act, busy } = useAct();
  const tills = boot.cashboxes.filter((c: Any) => c.shop_id === shop), types = boot.payment_types.map((p: Any) => ({ ...p, name: t(p.name) }));
  const all = boot.cashboxes.map((c: Any) => ({ id: c.id, name: `${boot.shops.find((s: Any) => s.id === c.shop_id)?.name} · ${c.name}` }));
  const make = (kind: string) => setD({ kind, amount: '', cashbox_id: tills[0]?.id, payment_type_id: types[0].id, to_cashbox_id: '', to_payment_type_id: '', category_id: '', supplier_id: '', comment: '' }), s = (x: Any) => setD({ ...d, ...x });
  const LABEL: Record<string, string> = { income: 'Income', expense: 'Expense', transfer: 'Move money', collection: 'Collect cash', supplier_pay: 'Pay a supplier' };
  return <Page title={t('Cash operations')} actions={can('finance.edit') && <><button className="btn" onClick={() => make('transfer')}>{t('Move money')}</button><button className="btn" onClick={() => make('collection')}>{t('Collect cash')}</button><button className="btn" onClick={() => make('income')}>{t('Income')}</button><button className="btn primary" onClick={() => make('expense')}><Plus size={16} aria-hidden />{t('Expense')}</button></>}>
    {can('finance.edit') && <Tabs value={tab} onChange={setTab} items={[['ops', t('Operations')], ['income', t('Income categories')], ['expense', t('Expense categories')]]} />}
    {tab !== 'ops' ? <NameList key={tab} list="fin_categories" rows={boot.fin_categories.filter((c: Any) => c.kind === tab)} extra={{ kind: tab }} /> : <><div className="filters"><DateRange from={from} to={to} set={set} /></div>
      {!data ? <Loading error={error} retry={reload} /> : <>{data.balances.length > 0 && <dl className="stats">{data.balances.map((b: Any, i: number) => <div key={i}><dt>{b.cashbox} · {t(b.payment)}</dt><dd className={b.amount < 0 ? 'neg' : ''}>{num(b.amount)}</dd></div>)}</dl>}
        <p className="hint">{t('Balances are all recorded movements. Cash left in the drawer when a shift opened is not included.')}</p>
        <Table rows={data.ops} empty={t('No operations in this period')} cols={[{ key: 'at', label: t('Date'), render: (r) => dateTime(r.at) }, { key: 'kind', label: t('Operation'), render: (r) => t(r.kind) }, { key: 'cashbox', label: t('Till') }, { key: 'payment', label: t('Payment type'), render: (r) => t(r.payment) }, { key: 'category', label: t('Category'), render: (r) => (r.category ? t(r.category) : '—') }, { key: 'in', label: t('Money in'), right: true, render: (r) => (r.in ? num(r.in) : '') }, { key: 'out', label: t('Money out'), right: true, render: (r) => (r.out ? num(r.out) : '') }, { key: 'user', label: t('Employee') }, { key: 'comment', label: t('Comment'), render: (r) => r.comment || '—' }]} /></>}</>}
    {d && <Modal title={t(LABEL[d.kind])} onClose={() => setD(null)} footer={<button className="btn primary" disabled={busy || !d.amount} onClick={() => act(async () => { await post('/money', d); setD(null); await reload(); }, 'Saved')}>{t('Save')}</button>}>
      <Field label={t('Amount')}><Money autoFocus value={d.amount} onChange={(amount) => s({ amount })} /></Field>{(d.kind === 'income' || d.kind === 'expense') && <Field label={t('Category')}><Select value={d.category_id} empty={t('Choose')} options={boot.fin_categories.filter((c: Any) => c.kind === d.kind).map((c: Any) => ({ ...c, name: t(c.name) }))} onChange={(category_id) => s({ category_id })} /></Field>}
      <div className="row"><Field label={t(d.kind === 'transfer' ? 'From till' : 'Till')}><Select value={d.cashbox_id} options={tills} onChange={(cashbox_id) => s({ cashbox_id })} /></Field><Field label={t('Payment type')}><Select value={d.payment_type_id} options={types} onChange={(payment_type_id) => s({ payment_type_id })} /></Field></div>
      {d.kind === 'transfer' && <div className="row"><Field label={t('To till')}><Select value={d.to_cashbox_id} empty={t('Choose')} options={all} onChange={(to_cashbox_id) => s({ to_cashbox_id })} /></Field><Field label={t('Payment type')}><Select value={d.to_payment_type_id} empty={t('Same')} options={types} onChange={(to_payment_type_id) => s({ to_payment_type_id })} /></Field></div>}
      <Field label={t('Comment')}><Text value={d.comment} onChange={(comment) => s({ comment })} /></Field></Modal>}
  </Page>;
}
