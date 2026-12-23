import { useState } from 'react';
import { t } from './i18n.ts';
import { num, type Any } from './lib.ts';
import { Loading, Page, SearchBox, Select, Table, useApp, useLoad, words } from './ui.tsx';
import { download } from './xlsx.ts';
import { lotText } from './numbers.tsx';

/** What is left: each product's quantity in each warehouse. */
export function Leftovers() {
  const { boot } = useApp(), { data, error, reload } = useLoad<Any[]>('/stock'), [shop, setShop] = useState(''), [q, setQ] = useState('');
  const w = words(q), rows = (data ?? []).filter((r) => (!shop || r.shop_id === shop) && w.every((x) => `${r.name} ${r.sku ?? ''} ${r.barcode ?? ''} ${r.lots.map((l: Any) => l.code).join(' ')}`.toLowerCase().includes(x)));
  const save = () => download('stock', [[t('Product'), t('Warehouse'), t('Quantity'), t('Numbers')], ...rows.map((r) => [r.name, r.shop, r.qty, lotText(r.lots)])]);
  return <Page title={t('Stock')}>
    <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder={t('Name, SKU, barcode or number')} />
      <Select aria-label={t('Warehouse')} value={shop} empty={t('All warehouses')} options={boot.shops} onChange={setShop} /></div>
    {!data ? <Loading error={error} retry={reload} /> : <Table key={`${shop} ${q}`} rows={rows} empty={t('Nothing found')} onDownload={rows.length ? save : undefined}
      cols={[{ key: 'name', label: t('Product') }, { key: 'shop', label: t('Warehouse') }, { key: 'qty', label: t('Quantity'), right: true, render: (r) => num(r.qty) }, ...(rows.some((r) => r.series) ? [{ key: 'lots', label: t('Numbers'), render: (r: Any) => <span title={lotText(r.lots)}>{lotText(r.lots, 5) || '—'}</span> }] : [])]} />}
  </Page>;
}
