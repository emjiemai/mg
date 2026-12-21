import { useState } from 'react';
import { t } from './i18n.ts';
import type { Any } from './lib.ts';
import { Field, Select, Text, useApp } from './ui.tsx';

export type Filter = { category?: string; brand?: string; supplier?: string; unit?: string; sku?: string; supplyFrom?: string; supplyTo?: string; retailFrom?: string; retailTo?: string; traits?: Record<string, string> };

const inRange = (v: number, from?: string, to?: string) => (!from || v >= Number(from)) && (!to || v <= Number(to));
const has = (v: unknown, part?: string) => !part?.trim() || String(v ?? '').toLowerCase().includes(part.trim().toLowerCase());

/** Whether a product passes every filter that is filled in. */
export const passes = (p: Any, f: Filter) =>
  (!f.category || p.category_id === f.category) && (!f.brand || p.brand_id === f.brand) && (!f.supplier || p.supplier_id === f.supplier) && (!f.unit || p.unit === f.unit) && has(p.sku, f.sku)
  && inRange(p.supply ?? 0, f.supplyFrom, f.supplyTo) && inRange(p.retail ?? 0, f.retailFrom, f.retailTo)
  && Object.entries(f.traits ?? {}).every(([id, v]) => has(p.traits?.[id], v));

/** The filter form. Nothing changes until Apply is pressed. */
export function Filters({ value, units, onApply }: { value: Filter; units: string[]; onApply: (f: Filter, shop: string) => void }) {
  const { boot, can, shop } = useApp(), [d, setD] = useState<Filter>(value), [at, setAt] = useState(shop);
  const set = (x: Filter) => setD((o) => ({ ...o, ...x }));
  const choose = (label: string, key: 'category' | 'brand' | 'supplier', list: Any[]) => <Field label={t(label)}><Select value={d[key]} onChange={(v) => set({ [key]: v })} empty={t('Choose')} options={list.filter((x) => !x.deleted) as any} /></Field>;
  const range = (label: string, from: 'supplyFrom' | 'retailFrom', to: 'supplyTo' | 'retailTo') => <div className="field"><span>{t(label)}</span><div className="price-range">
    {([[from, 'from'], [to, 'to']] as const).map(([k, word]) => <Text key={k} inputMode="numeric" aria-label={`${t(label)}: ${t(word)}`} placeholder={t(word)} value={d[k] ?? ''} onChange={(v) => set({ [k]: v.replace(/\D/g, '') })} />)}</div></div>;
  return <form className="filter-panel" onSubmit={(e) => { e.preventDefault(); onApply(d, at); }}>
    <Field label={t('Shop')}><Select value={at} onChange={setAt} options={boot.shops} /></Field>
    {choose('Category', 'category', boot.categories)}
    <Field label={t('SKU')}><Text value={d.sku ?? ''} onChange={(sku) => set({ sku })} /></Field>
    {choose('Brand', 'brand', boot.brands)}
    {choose('Supplier', 'supplier', boot.suppliers)}
    <Field label={t('Unit')}><Select value={d.unit} onChange={(unit) => set({ unit })} empty={t('Choose')} options={units.map((id) => ({ id, name: t(id) }))} /></Field>
    {can('products.cost') && range('Supply price', 'supplyFrom', 'supplyTo')}
    {range('Price', 'retailFrom', 'retailTo')}
    {boot.characteristics.filter((c: Any) => !c.deleted).map((c: Any) => <Field key={c.id} label={c.name}><Text value={d.traits?.[c.id] ?? ''} onChange={(v) => set({ traits: { ...d.traits, [c.id]: v } })} /></Field>)}
    <div className="filter-foot"><button type="button" className="btn" onClick={() => { setD({}); onApply({}, at); }}>{t('Reset filters')}</button><button className="btn primary">{t('Apply filters')}</button></div>
  </form>;
}
