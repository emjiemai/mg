import { useEffect } from 'react';
import { t } from './i18n.ts';
import { dateTime, num, post, type Any } from './lib.ts';
import { Empty, Loading, Page, useApp, useLoad } from './ui.tsx';

const WHAT: Record<string, string> = { sent: t('Transfer sent'), received: t('Transfer received'), cancelled: t('Transfer cancelled') };

/** What the owner is told about: stock moving between shops. Opening the page marks everything as read. */
export function Notices() {
  const { go } = useApp(), { data, error, reload } = useLoad<Any>('/notices');
  const top = data?.rows[0]?.id;
  useEffect(() => { if (top) void post('/notices/seen', { up_to: top }).then(() => dispatchEvent(new Event('notices-seen'))).catch(() => {}); }, [top]);
  return <Page title={t('Notifications')}>{!data ? <Loading error={error} retry={reload} /> : !data.rows.length ? <Empty>{t('No notifications yet')}</Empty> : <ul className="feed card-list">{data.rows.map((n: Any) => <li key={n.id}><button onClick={() => go('products/transfer')}>
    <span className="a"><b>{WHAT[n.kind]} #{n.number}{n.unread && <span className="badge active">{t('New')}</span>}</b><b>{n.from_shop} → {n.to_shop}</b></span>
    <span className="b"><span>{t('Quantity')}: {num(n.kind === 'received' ? n.received : n.units)}{n.kind === 'received' && n.received < n.units && <b className="neg"> ({t('Sent')}: {num(n.units)})</b>}</span><span>{n.user} · {dateTime(n.at)}</span></span></button></li>)}</ul>}</Page>;
}
