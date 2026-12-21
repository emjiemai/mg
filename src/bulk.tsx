import { useState } from 'react';
import { FileUp, LayoutGrid, Printer, Download, Archive, ArchiveRestore, Pencil, X } from 'lucide-react';
import { t } from './i18n.ts';
import { num, post, type Any } from './lib.ts';
import { readTable } from './xlsx.ts';
import { Confirm, Field, Modal, Select, useAct, useApp } from './ui.tsx';

/** First step of a mass operation: how the products are chosen. */
export function BulkStart({ products, onClose, onSelect, onPicked }: { products: Any[]; onClose: () => void; onSelect: () => void; onPicked: (ids: Set<string>, missed: number) => void }) {
  const [err, setErr] = useState('');
  const read = async (f?: File) => {
    if (!f) return;
    setErr('');
    try {
      const [head, ...body] = await readTable(f), cols = (head ?? []).map((h) => h.trim().toLowerCase());
      const code = cols.indexOf('barcode'), sku = cols.indexOf('sku');
      if (code < 0 && sku < 0) return setErr('The first row needs a barcode or sku column');
      const found = new Set<string>(); let missed = 0;
      for (const r of body) {
        const b = (r[code] ?? '').trim(), s = (r[sku] ?? '').trim().toLowerCase();
        if (!b && !s) continue;
        // A barcode names one product; an article number can cover all its sizes.
        const hit = products.filter((p) => (b ? p.barcode === b : p.sku.toLowerCase() === s));
        if (hit.length) hit.forEach((p) => found.add(p.id)); else missed++;
      }
      if (!found.size) return setErr('No products from the file were found');
      onPicked(found, missed);
    } catch (e) { setErr((e as Error).message); }
  };
  return <Modal wide title={t('Add products for mass operations')} onClose={onClose}>
    <div className="choose">
      <button className="on" onClick={onSelect}><LayoutGrid size={28} aria-hidden /><b>{t('Select products')}</b></button>
      <label><FileUp size={28} aria-hidden /><b>{t('Upload a file')}</b><small>{t('XLSX or CSV with a barcode or sku column')}</small><input type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={(e) => void read(e.target.files?.[0])} /></label>
    </div>
    {err && <p className="error" role="alert">{t(err)}</p>}
  </Modal>;
}

/** What can be done with the ticked products. */
export function BulkBar({ chosen, onTags, onExcel, onDone, onClose }: { chosen: Any[]; onTags: () => void; onExcel: () => void; onDone: () => Promise<void>; onClose: () => void }) {
  const { boot, can } = useApp(), { act, busy } = useAct(), [change, setChange] = useState<{ field: string; value: string } | null>(null), [ask, setAsk] = useState<boolean | null>(null);
  const none = !chosen.length, archive = chosen.some((p) => !p.archived);
  const run = (set: Any) => act(async () => { await post('/products/bulk', { ids: chosen.map((p) => p.id), set }); setChange(null); await onDone(); }, 'Saved');
  const LISTS: Record<string, [string, Any[]]> = { category_id: ['Category', boot.categories], brand_id: ['Brand', boot.brands], supplier_id: ['Supplier', boot.suppliers] };
  return <div className="bulk" role="region" aria-label={t('Actions')}>
    <b>{t('Selected')}: {num(chosen.length)}</b>{none && <small>{t('Tick products in the table')}</small>}
    <button className="btn" disabled={none} onClick={onTags}><Printer size={16} aria-hidden />{t('Price tags')}</button>
    <button className="btn" disabled={none} onClick={onExcel}><Download size={16} aria-hidden />Excel</button>
    {can('products.edit') && <><button className="btn" disabled={none} onClick={() => setChange({ field: 'category_id', value: '' })}><Pencil size={16} aria-hidden />{t('Change')}</button>
      <button className="btn" disabled={none || busy} onClick={() => setAsk(archive)}>{archive ? <Archive size={16} aria-hidden /> : <ArchiveRestore size={16} aria-hidden />}{t(archive ? 'Archive' : 'Restore')}</button></>}
    <button className="icon" aria-label={t('Close')} onClick={onClose}><X size={18} aria-hidden /></button>
    {change && <Modal title={`${t('Change')}: ${num(chosen.length)}`} onClose={() => setChange(null)} footer={<button className="btn primary" disabled={busy || !change.value} onClick={() => run({ [change.field]: change.value })}>{t('Save')}</button>}>
      <Field label={t('What to change')}><Select value={change.field} onChange={(field) => setChange({ field, value: '' })} options={Object.entries(LISTS).map(([id, [name]]) => ({ id, name: t(name) }))} /></Field>
      <Field label={t(LISTS[change.field]![0])}><Select value={change.value} onChange={(value) => setChange({ ...change, value })} empty={t('Choose')} options={LISTS[change.field]![1].filter((x) => !x.deleted) as any} /></Field></Modal>}
    {ask !== null && <Confirm text={`${t(ask ? 'Archived products are hidden from the till.' : 'The products will be sold again.')} ${t('Selected')}: ${num(chosen.length)}`} yes={t(ask ? 'Archive' : 'Restore')} onClose={() => setAsk(null)} onYes={() => void run({ archived: ask ? 1 : 0 })} />}
  </div>;
}
