import { useState } from 'react';
import { ChevronDown, Printer, UserRound } from 'lucide-react';
import { t } from './i18n.ts';
import { dateTime, get, load, localDay, num, post, qs, store, type Any } from './lib.ts';
import { Badge, Empty, Field, Loading, Modal, Money, Page, Qty, SearchBox, ShopChips, STATUS, Table, Tabs, Text, useAct, useApp, useLoad } from './ui.tsx';
import { newCart, type Cart } from './pos.tsx';
import { SapBadge } from './sap.tsx';
import { Dot, shopColor } from './charts.tsx';
import { printReceipt, vatOf } from './print.tsx';

export function Sales() {
  const { can } = useApp(), seeSales = can('sales.history') || can('sales.return'), [tab, setTab] = useState(seeSales ? 'list' : 'shifts');
  return <Page title={t('Sales')}><Tabs value={tab} onChange={setTab} items={[...(seeSales ? [['list', t('Receipts')]] : []), ...(can('shift.manage') ? [['shifts', t('Shifts')]] : [])] as any} />{tab === 'list' ? <Receipts /> : <Shifts />}</Page>;
}
export function DateRange({ from, to, set }: { from: string; to: string; set: (f: string, t: string) => void }) {
  const d = localDay(), back = (n: number) => localDay(Date.now() - n * 86_400_000), month = `${d.slice(0, 8)}01`;
  const presets: [string, string, string][] = [['Today', d, d], ['Yesterday', back(1), back(1)], ['7 days', back(6), d], ['This month', month, d], ['30 days', back(29), d]];
  return <div className="range"><div className="chips">{presets.map(([l, a, b]) => <button key={l} aria-pressed={from === a && to === b} onClick={() => set(a, b)}>{t(l)}</button>)}</div><Text type="date" aria-label={t('From')} value={from} max={to} onChange={(v) => v && set(v, v > to ? v : to)} /><Text type="date" aria-label={t('To')} value={to} min={from} onChange={(v) => v && set(v < from ? v : from, v)} /></div>;
}
function Receipts() {
  const { boot } = useApp(), [q, setQ] = useState(''), [shop, setShop] = useState(''), [r, setR] = useState<[string, string]>([localDay(), localDay()]), [open, setOpen] = useState<string | null>(null), [n, setN] = useState(200);
  const { data, error, reload } = useLoad<Any[]>(`/sales${qs({ shop, q, from: r[0], to: r[1] })}`), days = new Map<string, Any[]>();
  for (const x of (data ?? []).slice(0, n)) { const d = dateTime(x.at).slice(0, 10); days.set(d, [...(days.get(d) ?? []), x]); }
  const total = (l: Any[]) => l.reduce((s, x) => s + x.total, 0);
  return <>
    <div className="filters"><SearchBox value={q} onChange={setQ} placeholder={t('Receipt number, customer or phone')} />{!q && <DateRange from={r[0]} to={r[1]} set={(a, b) => setR([a, b])} />}</div>
    <ShopChips value={shop} onChange={setShop} />
    {!data ? <Loading error={error} retry={reload} /> : !data.length ? <Empty>{t('No receipts for this period')}</Empty> : <>
      <p className="found">{t('Receipts')}: <b>{num(data.length)}</b> · {t('Total')}: <b>{num(total(data))}</b></p>
      {[...days].map(([d, list]) => <details key={d} className="day" open><summary><b>{d}</b><span>{num(total(list))}</span><ChevronDown size={18} aria-hidden /></summary>
        <ul className="feed">{list.map((x) => <li key={x.id}><button onClick={() => setOpen(x.id)}>
          <span className="a"><b className="price">{t(STATUS[x.type]!)} #{x.number}</b><b className={x.total < 0 ? 'neg' : 'price'}>{num(x.total)} UZS</b></span>
          <span className="b"><span>{dateTime(x.at).slice(11)} <span className="pill">{num(x.units)} {t('pcs')}</span>{x.customer && <span className="pill"><UserRound size={13} aria-hidden />{x.customer}</span>}</span><span><small className="wide-col">{[...(x.payments ?? '').split(',').filter(Boolean).map(t), ...(x.debt ? [t('On credit')] : [])].join(', ')}</small> <Dot color={shopColor(boot, x.shop_id)} />{x.shop}</span></span>
        </button></li>)}</ul></details>)}
      {data.length > n && <button className="btn" onClick={() => setN(n + 200)}>{t('Show more')} ({num(data.length - n)})</button>}</>}
    {open && <ReceiptView id={open} onClose={() => setOpen(null)} />}
  </>;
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
    setShop(o.shop_id); go('till');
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
function Shifts() {
  const { shop, reload: boot } = useApp(), { data, error, reload } = useLoad<Any[]>(`/shifts${qs({ shop })}`), [open, setOpen] = useState<Any | null>(null), [counted, setCounted] = useState<number | ''>(''), { act, busy } = useAct();
  if (!data) return <Loading error={error} retry={reload} />;
  const diff = (h: Any) => (h.closed_at ? h.counted - h.expected : null);
  return <><Table empty={t('No shifts yet. Open one at the till.')} rows={data} onRow={(h) => { setOpen(h); setCounted(''); }} cols={[
    { key: 'opened_at', label: t('Opened'), render: (h) => dateTime(h.opened_at) }, { key: 'closed_at', label: t('Closed'), render: (h) => (h.closed_at ? dateTime(h.closed_at) : <span className="badge active">{t('Open now')}</span>) }, { key: 'cashbox', label: t('Till') }, { key: 'opened_name', label: t('Employee') },
    { key: 'expected', label: t('Cash expected'), right: true, render: (h) => num(h.expected) }, { key: 'counted', label: t('Cash counted'), right: true, render: (h) => num(h.counted) }, { key: 'diff', label: t('Difference'), right: true, render: (h) => (diff(h) ? <b className="neg">{num(diff(h))}</b> : num(diff(h))) }]} />
    {open && <Modal title={open.closed_at ? t('Shift') : t('Close the shift')} onClose={() => setOpen(null)} footer={!open.closed_at && <button className="btn primary" disabled={counted === '' || busy} onClick={() => act(async () => { const r = await post('/shifts/close', { cashbox_id: open.cashbox_id, counted }); setOpen({ ...open, ...r, closed_at: new Date().toISOString() }); await reload(); await boot(); }, 'Shift closed')}>{t('Close shift')}</button>}>
      <p>{open.cashbox} · {open.opened_name} · {dateTime(open.opened_at)}</p>
      <dl className="totals"><div><dt>{t('Opening cash')}</dt><dd>{num(open.opening)}</dd></div>{open.lines.map((l: Any, i: number) => <div key={i}><dt>{t(l.name)} · {t(`op.${l.kind}`)} ({l.n})</dt><dd>{num(l.amount)}</dd></div>)}<div className="strong"><dt>{t('Cash expected')}</dt><dd>{num(open.expected)}</dd></div>{open.closed_at && <><div><dt>{t('Cash counted')}</dt><dd>{num(open.counted)}</dd></div><div className="strong"><dt>{t('Difference')}</dt><dd>{num(open.counted - open.expected)}</dd></div></>}</dl>
      {!open.closed_at && <Field label={t('Count the cash in the drawer')}><Money autoFocus value={counted} onChange={setCounted} /></Field>}
      {!open.closed_at && counted !== '' && counted !== open.expected && <p className="error">{t('Difference')}: {num(counted - open.expected)}</p>}
    </Modal>}</>;
}
