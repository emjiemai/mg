import { useState } from 'react';
import { t } from './i18n.ts';
import { dateTime, post, type Any } from './lib.ts';
import { Field, Modal, useAct, useApp, useLoad } from './ui.tsx';

/** A message from whoever is using the program to the person who develops it. */
export function ReportProblem({ onClose }: { onClose: () => void }) {
  const { boot, toast } = useApp(), [text, setText] = useState(''), { act, busy } = useAct();
  const past = useLoad<Any[]>(boot.user.is_owner ? '/problems' : null);
  const send = () => act(async () => {
    const r = await post('/problems', { text, page: location.hash.slice(2) });
    toast(t(r.sent ? 'Sent to the developer' : 'Saved, but it has not reached the developer'), !r.sent);
    onClose();
  });
  return <Modal title={t('Report to developer')} onClose={onClose} footer={<button className="btn primary" disabled={busy || !text.trim()} onClick={send}>{t('Send')}</button>}>
    <Field label={t('What went wrong, or what is missing?')}><textarea autoFocus rows={6} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /></Field>
    <p className="hint">{t('Your name, company and the page you are on are sent with it.')}</p>
    {!!past.data?.length && <><h3>{t('Earlier reports')}</h3><ul className="plain">{past.data.map((r) => <li key={r.id}><p>{r.text}</p><small>{r.user} · {dateTime(r.at)} · {t(r.sent ? 'Delivered' : 'Not delivered')}</small></li>)}</ul></>}
  </Modal>;
}
