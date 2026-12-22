import { useState } from 'react';
import { t } from './i18n.ts';
import { dateTime, day, num, post, type Any } from './lib.ts';
import { Confirm, Field, Loading, Money, Page, Table, useAct, useApp, useLoad } from './ui.tsx';
import { download } from './xlsx.ts';

const time = (iso: string) => dateTime(iso).slice(-5);

/** The daily cash sheet: a seller opens and closes the day, then the owner signs it for good. */
export function CashDesk() {
  const { boot, shop } = useApp(), { data, error, reload } = useLoad<Any>(`/cash-days?shop=${shop}`), { act, busy } = useAct();
  const [sum, setSum] = useState<number | ''>(''), [sign, setSign] = useState<Any | null>(null);
  if (!data) return <Page title={t('Cash desk')}><Loading error={error} retry={reload} /></Page>;
  const rows: Any[] = data.rows, open = rows.find((r) => !r.closed_at), today = rows.find((r) => r.date === data.today);
  // What the seller has to do now: close the open day, correct today's count, or open today.
  const current = open ?? (today && !today.signed_at ? today : null), starting = !open && !today;
  const shopName = boot.all_shops.find((s: Any) => s.id === shop)?.name ?? '';
  const send = (path: string, body: Any) => void act(async () => { await post(path, body); setSum(''); await reload(); }, 'Done');
  const stat = (label: string, v: number, bad?: boolean) => <div><span>{t(label)}</span><b className={bad && v ? 'neg' : ''}>{num(v)}</b></div>;
  const sheet = () => download('cash-days', [
    [t('Day'), t('Branch'), t('Opened'), t('Manager'), t('Receipts'), t('Payouts'), t('Closed'), t('Manager'), t('Difference'), t('Signature')],
    ...rows.map((r) => [day(r.date), r.shop, r.opening, r.opened_name, r.income, r.outgo, r.closing ?? '', r.closed_name ?? '', r.difference ?? '', r.signed_name ? `${r.signed_name}, ${dateTime(r.signed_at)}` : '']),
  ]);
  return <Page title={t('Cash desk')}>
    {(starting || current) && <section className="cashday">
      <h2>{shopName} · {day(current?.date ?? data.today)}</h2>
      {current && <div className="stat-cards">{stat('Opened', current.opening)}{stat('Receipts', current.income)}{stat('Payouts', current.outgo)}{stat('Should be in the drawer', current.opening + current.income - current.outgo)}{current.closed_at && <>{stat('Closed', current.closing)}{stat('Difference', current.difference, true)}</>}</div>}
      <form onSubmit={(e) => { e.preventDefault(); if (sum !== '') send(current ? `/cash-days/${current.id}/close` : '/cash-days', current ? { closing: sum } : { shop_id: shop, opening: sum }); }}>
        <Field label={t(current ? 'Cash counted at closing' : 'Cash in the drawer at opening')}><Money value={sum} placeholder={!current && data.last != null ? num(data.last) : '0'} onChange={setSum} /></Field>
        <button className="btn primary big" disabled={busy || sum === ''}>{t(!current ? 'Open the day' : current.closed_at ? 'Correct the closing' : 'Close the day')}</button>
      </form>
    </section>}
    <Table rows={rows} empty={t('No days yet')} onDownload={rows.length ? sheet : undefined} cols={[
      { key: 'date', label: t('Day'), render: (r) => day(r.date) }, { key: 'shop', label: t('Branch'), wide: true },
      { key: 'opening', label: t('Opened'), right: true, render: (r) => <>{num(r.opening)}<small>{time(r.opened_at)}{r.gap ? <b className="neg"> ({r.gap > 0 ? '+' : ''}{num(r.gap)})</b> : null}</small></> },
      { key: 'opened_name', label: t('Manager'), wide: true },
      { key: 'income', label: t('Receipts'), right: true, render: (r) => num(r.income) }, { key: 'outgo', label: t('Payouts'), right: true, render: (r) => num(r.outgo) },
      { key: 'closing', label: t('Closed'), right: true, render: (r) => (r.closed_at ? <>{num(r.closing)}<small>{time(r.closed_at)}{r.difference ? <b className="neg"> ({r.difference > 0 ? '+' : ''}{num(r.difference)})</b> : null}</small></> : <span className="badge">{t('Open')}</span>) },
      { key: 'closed_name', label: t('Manager'), wide: true, render: (r) => r.closed_name ?? '—' },
      { key: 'signed', label: t('Signature'), render: (r) => (r.signed_at ? <><span className="badge active">✓ {r.signed_name}</span><small>{dateTime(r.signed_at)}</small></> : boot.user.is_owner && r.closed_at ? <button className="btn primary" disabled={busy} onClick={() => setSign(r)}>{t('Sign')}</button> : <span className="badge">{t('Not signed')}</span>) },
    ]} />
    {sign && <Confirm text={`${t('A signed day can never be changed or reopened. Sign it?')} ${day(sign.date)}, ${sign.shop}: ${num(sign.closing)} UZS`} yes={t('Sign')} onClose={() => setSign(null)} onYes={() => send(`/cash-days/${sign.id}/sign`, {})} />}
  </Page>;
}
