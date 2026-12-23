import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { ReactNode } from 'react';
import { t } from './i18n.ts';
import { lotText } from './numbers.tsx';
import { dateTime, ean13, num, type Any } from './lib.ts';

/** Prints one element through the browser, with a page size that fits it. */
function printNode(node: ReactNode, page: string) {
  document.getElementById('print')?.remove();
  const el = document.createElement('div'); el.id = 'print';
  document.body.append(el);
  const root = createRoot(el);
  flushSync(() => root.render(<><style>{`@page{${page}}`}</style>{node}</>));
  addEventListener('afterprint', () => { root.unmount(); el.remove(); }, { once: true });
  window.print();
}

/** VAT inside the total: returned goods take theirs back. */
export const vatOf = (o: Any) => o.items.reduce((s: number, i: Any) => s + (i.kind === 'return' ? -i.vat : i.vat), 0);

export function printReceipt(o: Any, boot: Any) {
  const rows: [string, number][] = [
    ...o.payments.map((p: Any) => [t(p.name), p.amount]), ...(o.cashback_used ? [[t('Cashback'), o.cashback_used]] : []), ...(o.gift ? [[t('Gift card'), o.gift]] : []), ...(o.debt ? [[t('On credit'), o.debt.amount]] : []),
  ] as any;
  printNode(
    <div className="slip">
      <h1>{boot.company}</h1><p className="c">{o.shop}{o.shop_address && <><br />{o.shop_address}</>}{o.shop_phone && <><br />{o.shop_phone}</>}</p>
      {o.void_at && <h1>{t('Cancelled sale')}</h1>}<p>{t('Receipt')} #{o.number}<br />{dateTime(o.at)}<br />{t('Cashier')}: {o.cashier}{o.customer && <><br />{t('Customer')}: {o.customer}</>}</p>
      <table><tbody>{o.items.map((i: Any) => <tr key={i.id}><td>{i.kind === 'return' && `${t('Return')}: `}{i.name}<br />{i.lots.length > 0 && <>{t(i.series === 1 ? 'Serial number' : 'Batch number')}: {lotText(i.lots)}<br /></>}{num(i.qty)} × {num(i.price)}{i.discount > 0 && ` − ${num(i.discount)}`}</td><td>{i.kind === 'return' ? '−' : ''}{num(i.total)}</td></tr>)}</tbody></table>
      <table className="tot"><tbody>{o.discount > 0 && <tr><td>{t('Discount')}</td><td>{num(o.discount)}</td></tr>}<tr><th>{t('Total')}</th><th>{num(o.total)}</th></tr>{vatOf(o) !== 0 && <tr><td>{t('Including VAT')}</td><td>{num(vatOf(o))}</td></tr>}{rows.map(([k, v], i) => <tr key={i}><td>{k}</td><td>{num(v)}</td></tr>)}{o.cashback_earned > 0 && <tr><td>{t('Cashback earned')}</td><td>{num(o.cashback_earned)}</td></tr>}</tbody></table>
      {boot.receipt_footer && <p className="c foot">{boot.receipt_footer}</p>}
    </div>, 'size:80mm auto;margin:3mm');
}

export function Bars({ code }: { code: string }) {
  const b = ean13(code); if (!b) return <span>{code}</span>;
  return <svg viewBox="0 0 113 40" className="bars" role="img" aria-label={code}>{[...b].map((x, i) => (x === '1' ? <rect key={i} x={i + 11} y="0" width="1.02" height="31" /> : null))}<text x="58" y="39" textAnchor="middle" fontSize="9">{code}</text></svg>;
}
export function printLabels(list: { p: Any; n: number }[], company: string) {
  printNode(<div className="labels">{list.flatMap(({ p, n }) => Array.from({ length: n }, (_, i) => <div className="label" key={`${p.id}-${i}`}><small>{company}</small><p>{p.name}</p><b>{num(p.retail)}</b><Bars code={p.barcode ?? ''} /></div>))}</div>, 'size:58mm 40mm;margin:0');
}

/** A plain A4 report; the browser's print window can save it as PDF. */
export function printReport(title: string, sub: string, totals: [string, string][], head: string[] = [], rows: (string | number)[][] = []) {
  printNode(
    <div className="report">
      <h1>{title}</h1><p>{sub}</p>
      <table><tbody>{totals.map(([k, v], i) => <tr key={i}><td>{k}</td><th>{v}</th></tr>)}</tbody></table>
      {rows.length > 0 && <table><thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{typeof v === 'number' ? num(v) : v}</td>)}</tr>)}</tbody></table>}
    </div>, 'size:A4;margin:12mm');
}
