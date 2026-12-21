import { useState } from 'react';
import { ArrowRight, CalendarDays, ChevronDown, ChevronUp, ListFilter, Printer, UserRound } from 'lucide-react';
import { t } from './i18n.ts';
import { dateTime, get, load, localDay, num, post, qs, store, type Any } from './lib.ts';
import { Badge, Empty, Field, Loading, Modal, Money, Page, Qty, SearchBox, ShopChips, STATUS, Table, Text, useAct, useApp, useLoad } from './ui.tsx';
import { newCart, type Cart } from './pos.tsx';
import { SapBadge } from './sap.tsx';
import { Dot, shopColor } from './charts.tsx';
import { printReceipt, printReport, vatOf } from './print.tsx';

export function DateRange({ from, to, set }: { from: string; to: string; set: (f: string, t: string) => void }) {
  const d = localDay(), back = (n: number) => localDay(Date.now() - n * 86_400_000), month = `${d.slice(0, 8)}01`;
  const presets: [string, string, string][] = [['Today', d, d], ['Yesterday', back(1), back(1)], ['7 days', back(6), d], ['This month', month, d], ['30 days', back(29), d]];
  return <div className="range"><div className="chips">{presets.map(([l, a, b]) => <button key={l} aria-pressed={from === a && to === b} onClick={() => set(a, b)}>{t(l)}</button>)}</div><div className="dates"><Text type="date" aria-label={t('From')} value={from} max={to} onChange={(v) => v && set(v, v > to ? v : to)} /><span aria-hidden>–</span><Text type="date" aria-label={t('To')} value={to} min={from} onChange={(v) => v && set(v < from ? v : from, v)} /></div></div>;
}
export function AllSales() {
  const { boot } = useApp(), today = localDay(), [q, setQ] = useState(''), [shop, setShop] = useState(''), [r, setR] = useState<[string, string]>([today, today]), [dates, setDates] = useState(false), [filters, setFilters] = useState(false), [open, setOpen] = useState<string | null>(null), [n, setN] = useState(200), [shut, setShut] = useState(new Set<string>());
  const { data, error, reload } = useLoad<Any[]>(`/sales${qs({ shop, q, from: r[0], to: r[1] })}`), days = new Map<string, Any[]>();
  for (const x of (data ?? []).slice(0, n)) { const d = dateTime(x.at).slice(0, 10); days.set(d, [...(days.get(d) ?? []), x]); }
  const list = data ?? [], sum = (f: (x: Any) => number) => Math.round(list.reduce((s, x) => s + (f(x) || 0), 0) * 1000) / 1000;
  const byType = (type: string) => list.filter((x) => x.type === type), pays = new Map<string, number>();
  for (const x of list) { for (const p of x.pays ?? []) pays.set(p.name, (pays.get(p.name) ?? 0) + p.amount); if (x.debt) pays.set('On credit', (pays.get('On credit') ?? 0) + x.debt); }
  const total = sum((x) => x.total), returns = byType('RETURN'), exchanges = byType('EXCHANGE');
  const counts: [string, string][] = [['Products', `${num(sum((x) => x.units))} ${t('pcs')}`], ['Sales', `${num(byType('SALE').length)} ${t('pcs')}`], ['Returns', `${num(returns.length)} ${t('pcs')}`], ['Sum of returns', `${num(returns.reduce((s, x) => s + x.total, 0))} UZS`], ['Exchanges', `${num(exchanges.length)} ${t('pcs')}`], ['Sum of exchanges', `${num(exchanges.reduce((s, x) => s + x.total, 0))} UZS`]];
  const dot = (d: string) => d.split('-').reverse().join('.'), period = r[0] === r[1] ? dot(r[0]) : `${dot(r[0])} – ${dot(r[1])}`;
  const print = () => printReport(t('All sales'), `${period} · ${boot.shops.find((s: Any) => s.id === shop)?.name ?? t('All shops')}`, [[t('Transactions'), num(list.length)], ...counts.map(([k, v]) => [t(k), v] as [string, string]), [t('Sum of transactions'), `${num(total)} UZS`], ...[...pays].map(([k, v]) => [t(k), num(v)] as [string, string])]);
  const flip = (d: string) => { const x = new Set(shut); if (!x.delete(d)) x.add(d); setShut(x); };
  return <div className="split">
    <div className="page">
      <header className="page-head"><h1>{t('All sales')} {data && <span className="count">{num(data.length)}</span>}</h1><button className="btn date-pick" aria-expanded={dates} onClick={() => setDates(!dates)}><CalendarDays size={18} aria-hidden /><span><small>{t(r[0] === today && r[1] === today ? 'Today' : 'Period')}</small>{period}</span></button></header>
      {dates && <DateRange from={r[0]} to={r[1]} set={(a, b) => setR([a, b])} />}
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Receipt number, customer or phone')} />{boot.shops.length > 1 && <button className="btn" aria-expanded={filters} onClick={() => setFilters(!filters)}><ListFilter size={18} aria-hidden />{t('Filters')}</button>}</div>
      {filters && <ShopChips value={shop} onChange={setShop} />}
      {!data ? <Loading error={error} retry={reload} /> : !data.length ? <Empty>{t('No receipts for this period')}</Empty> : <>
        {[...days].map(([d, rows]) => <section key={d} className="day-group"><button className="day-line" aria-expanded={!shut.has(d)} onClick={() => flip(d)}><span>{d}</span>{shut.has(d) ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}</button>
          {!shut.has(d) && <ul className="sale-cards">{rows.map((x) => <li key={x.id}><button onClick={() => setOpen(x.id)}>
            <span className="units">{num(x.units)} {t('pcs')}</span>
            <span className="grow"><b>{t(STATUS[x.type]!)} #{x.number}</b><small>{d} | {dateTime(x.at).slice(11)}</small>{x.customer && <span className="pill"><UserRound size={13} aria-hidden />{x.customer}</span>}</span>
            <span className="r"><b className={x.total < 0 ? 'neg' : 'price'}>{num(x.total)} UZS</b><small><Dot color={shopColor(boot, x.shop_id)} />{x.shop}</small></span>
            <ArrowRight size={18} aria-hidden /></button></li>)}</ul>}</section>)}
        {data.length > n && <button className="btn" onClick={() => setN(n + 200)}>{t('Show more')} ({num(data.length - n)})</button>}</>}
    </div>
    <aside className="summary">
      <button className="btn primary big" disabled={!list.length} onClick={print}>{t('Print the report')}<Printer size={18} aria-hidden /></button>
      <section><header><span>{t('Transactions')}</span><b>{num(list.length)} {t('pcs')}</b></header><dl>{counts.map(([k, v]) => <div key={k}><dt>{t(k)}</dt><dd>{v}</dd></div>)}</dl></section>
      <section><header><span>{t('Sum of transactions')}</span><b>{num(total)} UZS</b></header><dl>{[...pays].map(([k, v]) => <div key={k}><dt>{t(k)}</dt><dd>{num(v)} UZS</dd></div>)}</dl></section>
      {list.length >= 1000 && <p className="hint">{t('Only the latest 1000 receipts are counted. Choose a shorter period.')}</p>}
    </aside>
    {open && <ReceiptView id={open} onClose={() => setOpen(null)} />}
  </div>;
}
export function ReceiptView({ id, onClose }: { id: string; onClose: () => void }) {
  const { boot, can, go, setShop, toast } = useApp(), { data: o, error } = useLoad(`/sales/${id}`), [ret, setRet] = useState<Record<string, number | ''> | null>(null), { act, busy } = useAct();
  if (!o) return <Modal title={t('Receipt')} onClose={onClose}><Loading error={error} /></Modal>;
  const sold = o.items.filter((i: Any) => i.kind === 'sale'), left = (i: Any) => Math.round((i.qty - i.returned_qty) * 1000) / 1000, picked = ret ? sold.filter((i: Any) => ret[i.id]) : [];
  const start = () => act(async () => {
    const key = `cart:${o.shop_id}`, cur = await load<Cart>(key);
    if (cur && (cur.lines.length || cur.returns)) { toast(t('Finish or clear the open receipt at the till first'), true); return; }
    const customer = o.customer_id && can('customers.view') ? await get(`/customers/${o.customer_id}`) : null;
    await store(key, { ...newCart(), customer, returns: { number: o.number, items: picked.map((i: Any) => ({ item_id: i.id, qty: ret![i.id], name: i.name })) } } satisfies Cart);
    setShop(o.shop_id); go('sales/new');
  });
  return <Modal wide title={`${t('Receipt')} #${o.number}`} onClose={onClose} footer={ret ? <><button className="btn" onClick={() => setRet(null)}>{t('Go back')}</button><button className="btn primary" disabled={!picked.length || busy} onClick={start}>{t('Continue at the till')}</button></>
    : <><button className="btn" onClick={() => printReceipt(o, boot)}><Printer size={16} aria-hidden />{t('Print')}</button>{can('sales.return') && can('sales.sell') && sold.some((i: Any) => left(i) > 0) && <button className="btn" onClick={() => setRet({})}>{t('Return or exchange')}</button>}</>}>
    <p><Badge s={o.type} /> {dateTime(o.at)} · {o.shop} · {o.cashier}{o.customer && <> · {o.customer}</>}{!!o.offline && <> · {t('made offline')}</>}{o.sap && <> · <SapBadge s={o.sap.status} n={o.sap.sap_num} /></>}</p>
    {ret && <p>{t('Choose what is coming back. You can add new goods at the till to make it an exchange.')}</p>}
    <div className="table-wrap"><table><thead><tr><th>{t('Product')}</th><th className="r">{t('Quantity')}</th><th className="r">{t('Price')}</th><th className="r">{t('Discount')}</th><th className="r">{t('Total')}</th>{ret && <th className="r">{t('Return')}</th>}</tr></thead>
      <tbody>{(ret ? sold : o.items).map((i: Any) => <tr key={i.id}><td>{i.kind === 'return' && <Badge s="RETURN" />} {i.name}{i.returned_qty > 0 && <small> {t('returned')}: {num(i.returned_qty)}</small>}</td><td className="r">{num(i.qty)}</td><td className="r">{num(i.price)}</td><td className="r">{num(i.discount)}</td><td className="r">{i.kind === 'return' ? '−' : ''}{num(i.total)}</td>
        {ret && <td className="r">{left(i) > 0 ? <div className="row end"><Qty aria-label={`${t('Return')}: ${i.name}`} value={ret[i.id] ?? ''} divisible={!!i.divisible} onChange={(v) => setRet({ ...ret, [i.id]: v === '' ? '' : Math.min(v, left(i)) })} /><button className="btn" onClick={() => setRet({ ...ret, [i.id]: left(i) })}>{t('All')}</button></div> : '—'}</td>}</tr>)}</tbody></table></div>
    {!ret && <dl className="totals">{o.discount > 0 && <div><dt>{t('Discount')}</dt><dd>{num(o.discount)}</dd></div>}<div className="strong"><dt>{t('Total')}</dt><dd>{num(o.total)}</dd></div>{vatOf(o) !== 0 && <div><dt>{t('Including VAT')}</dt><dd>{num(vatOf(o))}</dd></div>}{o.payments.map((p: Any, i: number) => <div key={i}><dt>{t(p.name)}</dt><dd>{num(p.amount)}</dd></div>)}{o.cashback_used > 0 && <div><dt>{t('Cashback')}</dt><dd>{num(o.cashback_used)}</dd></div>}{o.gift > 0 && <div><dt>{t('Gift card')}</dt><dd>{num(o.gift)}</dd></div>}{o.debt && <div><dt>{t('On credit')}</dt><dd>{num(o.debt.amount)}</dd></div>}</dl>}
    {o.comment && <p>{o.comment}</p>}
  </Modal>;
}
export function Shifts() {
  const { shop, reload: boot } = useApp(), { data, error, reload } = useLoad<Any[]>(`/shifts${qs({ shop })}`), [open, setOpen] = useState<Any | null>(null), [counted, setCounted] = useState<number | ''>(''), { act, busy } = useAct();
  if (!data) return <Loading error={error} retry={reload} />;
  const diff = (h: Any) => (h.closed_at ? h.counted - h.expected : null);
  return <Page title={t('Cash shifts')}><Table empty={t('No shifts yet. Open one at the till.')} rows={data} onRow={(h) => { setOpen(h); setCounted(''); }} cols={[
    { key: 'opened_at', label: t('Opened'), render: (h) => dateTime(h.opened_at) }, { key: 'closed_at', label: t('Closed'), render: (h) => (h.closed_at ? dateTime(h.closed_at) : <span className="badge active">{t('Open now')}</span>) }, { key: 'cashbox', label: t('Till') }, { key: 'opened_name', label: t('Employee') },
    { key: 'expected', label: t('Cash expected'), right: true, render: (h) => num(h.expected) }, { key: 'counted', label: t('Cash counted'), right: true, render: (h) => num(h.counted) }, { key: 'diff', label: t('Difference'), right: true, render: (h) => (diff(h) ? <b className="neg">{num(diff(h))}</b> : num(diff(h))) }]} />
    {open && <Modal title={open.closed_at ? t('Shift') : t('Close the shift')} onClose={() => setOpen(null)} footer={!open.closed_at && <button className="btn primary" disabled={counted === '' || busy} onClick={() => act(async () => { const r = await post('/shifts/close', { cashbox_id: open.cashbox_id, counted }); setOpen({ ...open, ...r, closed_at: new Date().toISOString() }); await reload(); await boot(); }, 'Shift closed')}>{t('Close shift')}</button>}>
      <p>{open.cashbox} · {open.opened_name} · {dateTime(open.opened_at)}</p>
      <dl className="totals"><div><dt>{t('Opening cash')}</dt><dd>{num(open.opening)}</dd></div>{open.lines.map((l: Any, i: number) => <div key={i}><dt>{t(l.name)} · {t(`op.${l.kind}`)} ({l.n})</dt><dd>{num(l.amount)}</dd></div>)}<div className="strong"><dt>{t('Cash expected')}</dt><dd>{num(open.expected)}</dd></div>{open.closed_at && <><div><dt>{t('Cash counted')}</dt><dd>{num(open.counted)}</dd></div><div className="strong"><dt>{t('Difference')}</dt><dd>{num(open.counted - open.expected)}</dd></div></>}</dl>
      {!open.closed_at && <Field label={t('Count the cash in the drawer')}><Money autoFocus value={counted} onChange={setCounted} /></Field>}
      {!open.closed_at && counted !== '' && counted !== open.expected && <p className="error">{t('Difference')}: {num(counted - open.expected)}</p>}
    </Modal>}</Page>;
}
