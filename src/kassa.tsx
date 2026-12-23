import { useState } from 'react';
import { t } from './i18n.ts';
import { dateTime, day, num, post, type Any } from './lib.ts';
import { Confirm, Field, Loading, Money, Page, Table, useAct, useApp, useLoad } from './ui.tsx';
import { download } from './xlsx.ts';

const time = (iso: string) => dateTime(iso).slice(-5);

/** The daily cash sheet: a seller opens and closes the day, then the owner signs it for good. */
export function CashDesk() {
  const { boot, shop } = useApp(), { data, error, reload } = useLoad<Any>(`/cash-days?shop=${shop}`), { act, busy } = useAct();
  const [sum, setSum] = useState<number | ''>(''), [sign, setSign] = useState<Any | null>(null), [check, setCheck] = useState<string | null>(null);
  if (!data) return <Page title={t('Cash desk')}><Loading error={error} retry={reload} /></Page>;
  const rows: Any[] = data.rows, open = rows.find((r) => !r.closed_at), today = rows.find((r) => r.date === data.today);
  // What the seller has to do now: close the open day, correct today's count, or open today.
  const current = open ?? (today && !today.signed_at ? today : null), starting = !open && !today;
  // What is in the drawer: what was counted at closing, or until then what should be there.
  const left = (r: Any): number => (r.closed_at ? r.closing : r.opening + r.income - r.outgo);
  const cashless = (r: Any): Any[] => r.takings.filter((x: Any) => !boot.payment_types.some((p: Any) => p.is_cash && p.name === x.name));
  // Shown only when more than ordinary cash came in, so both kinds can be counted.
  const kinds = (r: Any): Any[] => { const x = r.takings.filter((y: Any) => !cashless(r).includes(y)); return x.length > 1 || (x[0] && x[0].name !== 'Cash') ? x : []; };
  const other = (r: Any): number => cashless(r).reduce((s: number, x: Any) => s + x.amount, 0);
  const split = (r: Any): string => cashless(r).map((x: Any) => `${t(x.name)}: ${num(x.amount)}`).join(', ');
  const shopName = boot.all_shops.find((s: Any) => s.id === shop)?.name ?? '';
  // What a typed sum should have been: the last closing when opening, opening + cash in − payouts when closing.
  const expected: number | null = current ? current.opening + current.income - current.outgo : data.last;
  const mismatch = (should: number, counted: number) => `${t('Warning: the cash does not match.')} ${t('Should be')}: ${num(should)} UZS. ${t('Counted')}: ${num(counted)} UZS. ${t('Difference')}: ${counted > should ? '+' : ''}${num(counted - should)} UZS.`;
  const typed = sum !== '' && expected != null && sum !== expected ? mismatch(expected, sum) : '';
  const save = () => send(current ? `/cash-days/${current.id}/close` : '/cash-days', current ? { closing: sum } : { shop_id: shop, opening: sum });
  const send = (path: string, body: Any) => void act(async () => { await post(path, body); setSum(''); await reload(); }, 'Done');
  const stat = (label: string, v: number, bad?: boolean) => <div><span>{t(label)}</span><b className={bad && v ? 'neg' : ''}>{num(v)}</b></div>;
  const sheet = () => download('cash-days', [
    [t('Day'), t('Branch'), t('Opened at'), t('At opening'), t('Managed by'), t('Cash income'), t('Payouts'), t('Left in the cash desk'), t('Difference'), t('Cashless income'), t('By way of paying'), t('Closed at'), t('Managed by'), t('Signature')],
    ...rows.map((r) => [day(r.date), r.shop, time(r.opened_at), r.opening, r.opened_name, r.income, r.outgo, left(r), r.difference ?? '', other(r), split(r), r.closed_at ? time(r.closed_at) : '', r.closed_name ?? '', r.signed_name ? `${r.signed_name}, ${dateTime(r.signed_at)}` : '']),
  ]);
  return <Page title={t('Cash desk')}>
    {rows[0] && <div className="cashleft"><span>{t('Left in the cash desk')} · {rows[0].shop} · {day(rows[0].date)}</span><b>{num(left(rows[0]))} UZS</b></div>}
    {(starting || current) && <section className="cashday">
      <h2>{shopName} · {day(current?.date ?? data.today)}</h2>
      {current && <div className="stat-cards">{stat('Opened', current.opening)}{stat('Cash income', current.income)}{stat('Payouts', current.outgo)}{stat('Should be in the drawer', current.opening + current.income - current.outgo)}{current.closed_at && <>{stat('Left in the cash desk', current.closing)}{stat('Difference', current.difference, true)}</>}</div>}
      {current && kinds(current).length > 0 && <p className="hint">{t('Cash income')}: {kinds(current).map((x: Any) => `${t(x.name)}: ${num(x.amount)}`).join(', ')}</p>}
      {current && other(current) > 0 && <p className="hint">{t('Cashless income')} ({t('not in the drawer')}): <b>{num(other(current))}</b> · {split(current)}</p>}
      {current?.closed_at && !!current.difference && <p className="warn" role="alert">{mismatch(current.closing - current.difference, current.closing)}</p>}
      <form onSubmit={(e) => { e.preventDefault(); if (sum !== '') if (typed) setCheck(typed); else save(); }}>
        <Field label={t(current ? 'Cash counted at closing' : 'Cash in the drawer at opening')}><Money value={sum} placeholder={!current && data.last != null ? num(data.last) : '0'} onChange={setSum} /></Field>
        <button className="btn primary big" disabled={busy || sum === ''}>{t(!current ? 'Open the day' : current.closed_at ? 'Correct the closing' : 'Close the day')}</button>
      </form>
      {typed && <p className="warn" role="alert">{typed}</p>}
    </section>}
    <Table rows={rows} empty={t('No days yet')} onDownload={rows.length ? sheet : undefined} cols={[
      { key: 'date', label: t('Day'), render: (r) => day(r.date) }, { key: 'shop', label: t('Branch'), wide: true },
      { key: 'opening', label: t('Opened at'), right: true, render: (r) => <>{time(r.opened_at)}<small>{num(r.opening)}{r.gap ? <b className="neg"> ({r.gap > 0 ? '+' : ''}{num(r.gap)})</b> : null}</small></> },
      { key: 'opened_name', label: t('Managed by'), wide: true },
      { key: 'income', label: t('Cash income'), right: true, render: (r) => <>{num(r.income)}{kinds(r).map((x: Any) => <small key={x.name}>{t(x.name)}: {num(x.amount)}</small>)}</> }, { key: 'outgo', label: t('Payouts'), right: true, render: (r) => num(r.outgo) },
      { key: 'left', label: t('Left in the cash desk'), right: true, render: (r) => <><b>{num(left(r))}</b>{r.difference ? <small className="neg">{r.difference > 0 ? '+' : ''}{num(r.difference)}</small> : null}</> },
      { key: 'cashless', label: t('Cashless income'), right: true, render: (r) => <>{num(other(r))}{cashless(r).map((x: Any) => <small key={x.name}>{t(x.name)}: {num(x.amount)}</small>)}</> },
      { key: 'closing', label: t('Closed at'), right: true, render: (r) => (r.closed_at ? time(r.closed_at) : <span className="badge">{t('Open')}</span>) },
      { key: 'closed_name', label: t('Managed by'), wide: true, render: (r) => r.closed_name ?? '—' },
      { key: 'signed', label: t('Signature'), render: (r) => (r.signed_at ? <><span className="badge active">✓ {r.signed_name}</span><small>{dateTime(r.signed_at)}</small></> : boot.user.is_owner && r.closed_at ? <button className="btn primary" disabled={busy} onClick={() => setSign(r)}>{t('Sign')}</button> : <span className="badge">{t('Not signed')}</span>) },
    ]} />
    {check && <Confirm text={`${check} ${t('Save anyway?')}`} yes={t('Save')} onClose={() => setCheck(null)} onYes={save} />}
    {sign && <Confirm text={`${sign.difference ? `${mismatch(sign.closing - sign.difference, sign.closing)} ` : ''}${t('A signed day can never be changed or reopened. Sign it?')} ${day(sign.date)}, ${sign.shop}: ${num(sign.closing)} UZS`} yes={t('Sign')} onClose={() => setSign(null)} onYes={() => send(`/cash-days/${sign.id}/sign`, {})} />}
  </Page>;
}
