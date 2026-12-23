import { useState } from 'react';
import { ArrowRight, Ban, CalendarDays, ChevronDown, ChevronUp, ListFilter, Printer, UserRound } from 'lucide-react';
import { t } from './i18n.ts';
import { dateTime, get, load, localDay, num, post, qs, store, type Any } from './lib.ts';
import { Badge, Empty, Field, Loading, Modal, Money, Page, Qty, SearchBox, ShopChips, STATUS, Table, Text, outcome, useAct, useApp, useLoad } from './ui.tsx';
import { newCart, type Cart } from './pos.tsx';
import { SapBadge } from './sap.tsx';
import { Dot, shopColor } from './charts.tsx';
import { lotText, NumbersButton, type Lot } from './numbers.tsx';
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
  // A cancelled sale and its reversal cancel each other out, so neither counts as a sale or a return.
  const real = list.filter((x) => !x.void_at && !x.undoes), byType = (type: string) => real.filter((x) => x.type === type), pays = new Map<string, number>();
  for (const x of list) { for (const p of x.pays ?? []) pays.set(p.name, (pays.get(p.name) ?? 0) + p.amount); if (x.debt) pays.set('On credit', (pays.get('On credit') ?? 0) + x.debt); }
  const total = sum((x) => x.total), returns = byType('RETURN'), exchanges = byType('EXCHANGE');
  const counts: [string, string][] = [['Products', `${num(real.reduce((s, x) => s + (x.units || 0), 0))} ${t('pcs')}`], ['Sales', `${num(byType('SALE').length)} ${t('pcs')}`], ['Returns', `${num(returns.length)} ${t('pcs')}`], ['Sum of returns', `${num(returns.reduce((s, x) => s + x.total, 0))} UZS`], ['Exchanges', `${num(exchanges.length)} ${t('pcs')}`], ['Sum of exchanges', `${num(exchanges.reduce((s, x) => s + x.total, 0))} UZS`], ['Cancelled sales', `${num(list.filter((x) => x.void_at).length)} ${t('pcs')}`]];
  const dot = (d: string) => d.split('-').reverse().join('.'), period = r[0] === r[1] ? dot(r[0]) : `${dot(r[0])} – ${dot(r[1])}`;
  const print = () => printReport(t('All sales'), `${period} · ${boot.shops.find((s: Any) => s.id === shop)?.name ?? t('All shops')}`, [[t('Transactions'), num(list.length)], ...counts.map(([k, v]) => [t(k), v] as [string, string]), [t('Sum of transactions'), `${num(total)} UZS`], ...[...pays].map(([k, v]) => [t(k), num(v)] as [string, string])]);
  const flip = (d: string) => { const x = new Set(shut); if (!x.delete(d)) x.add(d); setShut(x); };
  return <div className="split">
    <div className="page">
      <header className="page-head"><h1>{t('All sales')} {data && <span className="count">{num(data.length)}</span>}</h1><button className="btn date-pick" aria-expanded={dates} onClick={() => setDates(!dates)}><CalendarDays size={18} aria-hidden /><span><small>{t(r[0] === today && r[1] === today ? 'Today' : 'Period')}</small>{period}</span></button></header>
      {dates && <DateRange from={r[0]} to={r[1]} set={(a, b) => setR([a, b])} />}
      <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Receipt or serial number, customer, phone')} />{boot.shops.length > 1 && <button className="btn" aria-expanded={filters} onClick={() => setFilters(!filters)}><ListFilter size={18} aria-hidden />{t('Filters')}</button>}</div>
      {filters && <ShopChips value={shop} onChange={setShop} />}
      {!data ? <Loading error={error} retry={reload} /> : !data.length ? <Empty>{t('No receipts for this period')}</Empty> : <>
        {[...days].map(([d, rows]) => <section key={d} className="day-group"><button className="day-line" aria-expanded={!shut.has(d)} onClick={() => flip(d)}><span>{d}</span>{shut.has(d) ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}</button>
          {!shut.has(d) && <ul className="sale-cards">{rows.map((x) => <li key={x.id} className={x.void_at ? 'void' : ''}><button onClick={() => setOpen(x.id)}>
            <span className="units">{num(x.units)} {t('pcs')}</span>
            <span className="grow"><b>{t(STATUS[x.type]!)} #{x.number}</b>{x.void_at && <Badge s="VOID" />}{!!x.sap_by_hand && <Badge s="BY_HAND" />}{x.undoes && <small>{t('Cancels receipt')} #{x.undoes}</small>}<small>{d} | {dateTime(x.at).slice(11)}</small>{x.void_at && <small>{x.void_name}: {x.void_reason}</small>}{!x.undoes && x.type !== 'SALE' && x.comment && <small>{x.cashier}: {x.comment}</small>}{x.customer && <span className="pill"><UserRound size={13} aria-hidden />{x.customer}</span>}</span>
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
    {open && <ReceiptView id={open} onClose={() => setOpen(null)} onChange={reload} />}
  </div>;
}
export function ReceiptView({ id, onClose, onChange }: { id: string; onClose: () => void; onChange?: () => void }) {
  const { boot, can, go, setShop, toast, done } = useApp(), [off, setOff] = useState<string | null>(null), [why, setWhy] = useState(''), { data: o, error, reload } = useLoad(`/sales/${id}`), [ret, setRet] = useState<Record<string, number | ''> | null>(null), [retLots, setRetLots] = useState<Record<string, Lot[]>>({}), { act, busy } = useAct();
  if (!o) return <Modal title={t('Receipt')} onClose={onClose}><Loading error={error} /></Modal>;
  const sold = o.items.filter((i: Any) => i.kind === 'sale'), left = (i: Any) => Math.round((i.qty - i.returned_qty) * 1000) / 1000, picked = ret ? sold.filter((i: Any) => ret[i.id]) : [];
  const start = () => act(async () => {
    const key = `cart:${o.shop_id}`, cur = await load<Cart>(key);
    if (cur && (cur.lines.length || cur.returns)) { toast(t('Finish or clear the open receipt at the till first'), true); return; }
    const customer = o.customer_id && can('customers.view') ? await get(`/customers/${o.customer_id}`) : null;
    await store(key, { ...newCart(), customer, comment: why.trim(), returns: { number: o.number, items: picked.map((i: Any) => ({ item_id: i.id, qty: ret![i.id], name: i.name, lots: retLots[i.id] })) } } satisfies Cart);
    setShop(o.shop_id); go('sales/new');
  });
  const cancelSale = () => act(async () => {
    const x = await post(`/sales/${o.id}/cancel`, { reason: off }), saved = outcome(x.sap);
    setOff(null); done(t('Sale cancelled'), [...saved.lines, `${t('Receipt')} #${o.number}`].join('\n'), saved.warn);
    await reload(); onChange?.();
  }, undefined, 'Cancelling the sale…');
  return <Modal wide title={`${t('Receipt')} #${o.number}`} onClose={onClose} footer={ret ? <><button className="btn" onClick={() => setRet(null)}>{t('Go back')}</button><button className="btn primary" disabled={!picked.length || !why.trim() || busy} onClick={start}>{t('Continue at the till')}</button></>
    : <><button className="btn" onClick={() => printReceipt(o, boot)}><Printer size={16} aria-hidden />{t('Print')}</button>{!!boot.user.is_owner && o.type === 'SALE' && !o.void_at && !sold.some((i: Any) => i.returned_qty > 0) && <button className="btn danger" onClick={() => setOff('')}><Ban size={16} aria-hidden />{t('Cancel the sale')}</button>}{can('sales.return') && can('sales.sell') && sold.some((i: Any) => left(i) > 0) && <button className="btn" onClick={() => setRet({})}>{t('Return or exchange')}</button>}</>}>
    <p><Badge s={o.type} /> {dateTime(o.at)} · {o.shop} · {o.cashier}{o.customer && <> · {o.customer}</>}{!!o.offline && <> · {t('made offline')}</>}{!!o.sap_by_hand && <> · <Badge s="BY_HAND" /></>}{o.sap && !o.sap_by_hand && <> · <SapBadge s={o.sap.status} n={o.sap.sap_num} /></>}</p>
    {o.void_at && <div className="void-note"><b>{t('This sale is cancelled')}</b><p>{t('Reason')}: {o.void_reason}</p><p>{t('Who')}: {o.void_name} · {dateTime(o.void_at)}</p></div>}
    {o.undoes && <p>{t('Cancels receipt')} #{o.undoes}</p>}
    {off !== null && <Modal center title={`${t('Cancel the sale')}: ${t('Receipt')} #${o.number}`} onClose={() => setOff(null)} footer={<><button className="btn" onClick={() => setOff(null)}>{t('Go back')}</button><button className="btn danger" disabled={!off.trim() || busy} onClick={cancelSale}>{t('Cancel the sale')}</button></>}>
      <p>{t('The sale stays in the history. Its goods go back to stock and its money goes back to the customer. This cannot be undone.')}</p>
      <Field label={`${t('Reason')} *`}><textarea autoFocus required rows={3} maxLength={500} value={off} placeholder={t('Why is this sale wrong?')} onChange={(e) => setOff(e.target.value)} /></Field></Modal>}
    {ret && <p>{t('Choose what is coming back. You can add new goods at the till to make it an exchange.')}</p>}
    <div className="table-wrap"><table><thead><tr><th>{t('Product')}</th><th>{t('SKU')}</th><th className="r">{t('Quantity')}</th><th className="r">{t('Price')}</th><th className="r">{t('Discount')}</th><th className="r">{t('Total')}</th>{ret && <th className="r">{t('Return')}</th>}</tr></thead>
      <tbody>{(ret ? sold : o.items).map((i: Any) => <tr key={i.id}><td>{i.kind === 'return' && <Badge s="RETURN" />} {i.name}{i.returned_qty > 0 && <small> {t('returned')}: {num(i.returned_qty)}</small>}{i.lots.length > 0 && <small>{t(i.series === 1 ? 'Serial number' : 'Batch number')}: {lotText(i.lots)}</small>}</td><td className="sku">{i.sku || '—'}</td><td className="r">{num(i.qty)}</td><td className="r">{num(i.price)}</td><td className="r">{num(i.discount)}</td><td className="r">{i.kind === 'return' ? '−' : ''}{num(i.total)}</td>
        {ret && <td className="r">{left(i) > 0 ? <div className="row end"><Qty aria-label={`${t('Return')}: ${i.name}`} value={ret[i.id] ?? ''} divisible={!!i.divisible} onChange={(v) => setRet({ ...ret, [i.id]: v === '' ? '' : Math.min(v, left(i)) })} /><button className="btn" onClick={() => setRet({ ...ret, [i.id]: left(i) })}>{t('All')}</button>{i.series > 0 && i.lots_left.length > 0 && Number(ret[i.id]) > 0 && Number(ret[i.id]) < left(i) && <NumbersButton name={i.name} series={i.series} divisible={!!i.divisible} qty={Number(ret[i.id])} from={i.lots_left} value={retLots[i.id] ?? []} onChange={(l) => setRetLots({ ...retLots, [i.id]: l })} />}</div> : '—'}</td>}</tr>)}</tbody></table></div>
    {ret && <Field label={`${t('Why are the goods coming back?')} *`}><textarea required rows={2} maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} /></Field>}
    {!ret && <dl className="totals">{o.discount > 0 && <div><dt>{t('Discount')}</dt><dd>{num(o.discount)}</dd></div>}<div className="strong"><dt>{t('Total')}</dt><dd>{num(o.total)}</dd></div>{vatOf(o) !== 0 && <div><dt>{t('Including VAT')}</dt><dd>{num(vatOf(o))}</dd></div>}{o.payments.map((p: Any, i: number) => <div key={i}><dt>{t(p.name)}</dt><dd>{num(p.amount)}</dd></div>)}{o.cashback_used > 0 && <div><dt>{t('Cashback')}</dt><dd>{num(o.cashback_used)}</dd></div>}{o.gift > 0 && <div><dt>{t('Gift card')}</dt><dd>{num(o.gift)}</dd></div>}{o.debt && <div><dt>{t('On credit')}</dt><dd>{num(o.debt.amount)}</dd></div>}</dl>}
    {o.comment && <p>{o.type !== 'SALE' && `${t('Reason')}: `}{o.comment}</p>}
  </Modal>;
}
