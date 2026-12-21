import { useState } from 'react';
import { t } from './i18n.ts';
import { post } from './lib.ts';
import { Confirm, Field, Loading, Page, Text, useAct, useApp, useLoad } from './ui.tsx';

/** Every employee can open this page, whatever their role allows. */
export function Account() {
  const { data: a, error, reload } = useLoad('/account'), { toast, can } = useApp(), { act, busy } = useAct();
  const blank = { current: '', password: '', again: '' }, [d, setD] = useState(blank), [ask, setAsk] = useState(false);
  if (!a) return <Page title={t('My account')}><Loading error={error} retry={reload} /></Page>;
  const field = (k: keyof typeof blank, label: string, auto: string, hint?: string) => <Field label={label} hint={hint}><Text type="password" required autoComplete={auto} value={d[k]} onChange={(v) => setD({ ...d, [k]: v })} /></Field>;
  return <Page title={t('My account')}>
    <section className="card narrow"><dl className="totals"><div><dt>{t('Name')}</dt><dd>{a.name}</dd></div><div><dt>{t('Login')}</dt><dd>{a.login}</dd></div><div><dt>{t('Role')}</dt><dd>{t(a.role)}</dd></div><div><dt>{t('Shops')}</dt><dd>{a.shops ? a.shops.join(', ') : t('All shops')}</dd></div></dl>
      <p className="hint">{t(can('settings.manage') ? 'You can change these in Settings, under Employees.' : 'To change these, ask someone who manages employees in Settings.')}</p></section>
    <form className="card narrow" onSubmit={(e) => {
      e.preventDefault();
      if (d.password !== d.again) return toast(t('The new passwords do not match'), true);
      void act(async () => { await post('/account/password', { current: d.current, password: d.password }); setD(blank); await reload(); }, 'Password changed');
    }}><h2>{t('Change password')}</h2>
      {field('current', t('Current password'), 'current-password')}{field('password', t('New password'), 'new-password', t('At least 8 characters'))}{field('again', t('New password again'), 'new-password')}
      <p className="hint">{t('Other devices will be signed out.')}</p><button className="btn primary" disabled={busy || !d.current || !d.password || !d.again}>{t('Change password')}</button></form>
    <section className="card narrow"><h2>{t('Other devices')}</h2><p>{a.others ? `${t('Also signed in elsewhere')}: ${a.others}` : t('You are signed in only here.')}</p>
      {a.others > 0 && <button className="btn" disabled={busy} onClick={() => setAsk(true)}>{t('Sign out other devices')}</button>}</section>
    {ask && <Confirm text={t('Sign out everywhere except here?')} yes={t('Sign out other devices')} onClose={() => setAsk(false)} onYes={() => void act(async () => { await post('/account/sign-out-others'); await reload(); }, 'Done')} />}
  </Page>;
}
