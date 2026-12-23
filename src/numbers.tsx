import { useState } from 'react';
import { X } from 'lucide-react';
import { t } from './i18n.ts';
import { num, q3, type Any } from './lib.ts';
import { Modal, Qty, ScanButton, Scanner, useApp } from './ui.tsx';

export type Lot = { code: string; qty: number };
export const sumLots = (l: Lot[] | null | undefined) => q3((l ?? []).reduce((s, x) => s + (Number(x.qty) || 0), 0));
/** Numbers in one line. A batch shows its quantity when there are several. */
export const lotText = (l: Lot[] | null | undefined, max = Infinity) => { const all = l ?? [], cut = all.slice(0, max).map((x) => (x.qty !== 1 && all.length > 1 ? `${x.code} (${num(x.qty)})` : x.code)).join(', '); return all.length > max ? `${cut} +${all.length - max}` : cut; };
export const numbersTitle = (series: number) => t(series === 1 ? 'Serial numbers' : 'Batch numbers');

/** Which numbers leave the shop. When everything left is one batch there is nothing to choose. */
export function lotsOut(p: Any, qty: number, lots: Lot[] = []): { lots: Lot[]; ok: boolean } {
  if (!p.series) return { lots: [], ok: true };
  const have: Lot[] = p.lots ?? [], without = Math.max(0, q3(p.qty - sumLots(have)));
  const use = !lots.length && have.length === 1 && !without && qty > 0 && qty <= have[0]!.qty ? [{ code: have[0]!.code, qty }] : lots;
  const rest = q3(qty - sumLots(use));
  return { lots: use, ok: rest >= 0 && rest <= without && use.every((x) => x.qty > 0) };
}

/** Typing or scanning serial or batch numbers. With `from`, only those can be chosen. */
export function Numbers({ series, qty, value, from, onChange, divisible }: { series: number; qty: number; value: Lot[]; from?: Lot[]; onChange: (l: Lot[]) => void; divisible?: boolean }) {
  const { toast } = useApp(), [s, setS] = useState(''), [scan, setScan] = useState(false), sum = sumLots(value), left = Math.max(0, q3(qty - sum));
  const add = (raw: string) => {
    const code = raw.trim(); if (!code) return;
    if (value.some((x) => x.code === code)) return toast(`${t('This number is already in the list')}: ${code}`, true);
    const known = from?.find((x) => x.code === code);
    if (from && !known) return toast(`${t('There is no such number here')}: ${code}`, true);
    if (!left) return toast(t('All the numbers are entered already'), true);
    onChange([...value, { code, qty: series === 1 ? 1 : Math.min(left, known?.qty ?? left) }]); setS('');
  };
  const free = (from ?? []).filter((x) => !value.some((y) => y.code === x.code) && x.code.toLowerCase().includes(s.trim().toLowerCase()));
  return <div className="numbers">
    <p role="status" className={sum === qty ? 'pos-n' : ''}>{numbersTitle(series)}: {num(sum)} / {num(qty)}</p>
    <div className="row"><input className="grow" value={s} maxLength={36} autoComplete="off" aria-label={t('Scan or type a number')} placeholder={t('Scan or type a number')} onChange={(e) => setS(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add(s); } }} /><ScanButton onClick={() => setScan(true)} /><button type="button" className="btn" disabled={!s.trim()} onClick={() => add(s)}>{t('Add')}</button></div>
    {value.length > 0 && <ul>{value.map((x) => <li key={x.code}><b>{x.code}</b>{series === 2 && <Qty aria-label={`${t('Quantity')}: ${x.code}`} divisible={!!divisible} value={x.qty || ''} onChange={(v) => onChange(value.map((y) => (y === x ? { ...y, qty: Number(v) || 0 } : y)))} />}<button type="button" className="icon" aria-label={`${t('Remove')}: ${x.code}`} onClick={() => onChange(value.filter((y) => y !== x))}><X size={16} /></button></li>)}</ul>}
    {left > 0 && free.length > 0 && <><p className="hint">{t('In stock')}</p><div className="chips">{free.slice(0, 30).map((x) => <button type="button" key={x.code} onClick={() => add(x.code)}>{x.code}{series === 2 && ` · ${num(x.qty)}`}</button>)}</div></>}
    {scan && <Scanner onClose={() => setScan(false)} onCode={(c) => { setScan(false); add(c); }} />}
  </div>;
}

/** The same behind a button, for a row of a table. */
export function NumbersButton({ name, ...p }: { name: string } & Parameters<typeof Numbers>[0]) {
  const [open, setOpen] = useState(false), sum = sumLots(p.value);
  return <><button type="button" className={`btn numbers-btn${sum === p.qty ? '' : ' owed'}`} aria-label={`${numbersTitle(p.series)}: ${name}`} onClick={() => setOpen(true)}>{t('Numbers')} {num(sum)}/{num(p.qty)}</button>
    {open && <Modal title={name} onClose={() => setOpen(false)} footer={<button className="btn primary" onClick={() => setOpen(false)}>{t('Done')}</button>}><Numbers {...p} /></Modal>}</>;
}
