import { useState } from 'react';
import { Download, FileCheck2, FileUp } from 'lucide-react';
import { t } from './i18n.ts';
import { post, type Any } from './lib.ts';
import { Field, Loading, Modal, Select, Table, Tabs, useAct, useApp, useCatalog, SupplierField } from './ui.tsx';
import { download, readTable } from './xlsx.ts';

export const FIELDS = ['name', 'barcode', 'sku', 'category', 'brand', 'supplier', 'unit', 'supply', 'retail', 'qty'];

/** Reads barcodes (or SKUs) and quantities into a draft transfer. Nothing moves until the draft is sent. */
export function TransferFile({ first, onClose, onReady }: { first: Any; onClose: () => void; onReady: (id: string) => Promise<void> }) {
  const cat = useCatalog(), { act, busy } = useAct(), { toast } = useApp(), [file, setFile] = useState(''), [items, setItems] = useState<Any[] | null>(null), [err, setErr] = useState(''), [over, setOver] = useState(false);
  const read = async (f?: File) => {
    setErr(''); setItems(null); if (!f) return;
    setFile(f.name);
    try {
      const [head, ...body] = await readTable(f), at = (k: string) => (head ?? []).findIndex((h) => h.trim().toLowerCase() === k), code = at('barcode'), sku = at('sku'), qty = at('qty');
      if ((code < 0 && sku < 0) || qty < 0) throw new Error('The first row needs a qty column, and a barcode or sku column');
      const sum = new Map<string, number>(), goods = cat.products.filter((p) => p.type === 'product' && !p.is_variative && !p.archived);
      body.forEach((r, i) => {
        const b = (r[code] ?? '').trim(), s = (r[sku] ?? '').trim().toLowerCase(), n = Number((r[qty] ?? '').replace(/[\s\u00a0]/g, '').replace(',', '.'));
        if (!b && !s) return;
        const hits = goods.filter((p) => (b ? p.barcode === b : p.sku.toLowerCase() === s));
        // One wrong line stops the file: goods must not be left behind unnoticed.
        if (hits.length !== 1) throw new Error(`${t('Row')} ${i + 2}: ${t(hits.length ? 'several products have this SKU, use the barcode' : 'the product was not found')}: ${b || s}`);
        if (!(n > 0)) throw new Error(`${t('Row')} ${i + 2}: ${t('enter a quantity')}`);
        sum.set(hits[0]!.id, Math.round(((sum.get(hits[0]!.id) ?? 0) + n) * 1000) / 1000);
      });
      if (!sum.size) throw new Error('The file has no rows');
      setItems([...sum].map(([product_id, q]) => ({ product_id, qty: q })));
    } catch (e) { setErr((e as Error).message); }
  };
  return <Modal title={t('Transfer from a file')} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t('Go back')}</button><button className="btn primary" disabled={!items || busy} onClick={() => act(async () => { const r = await post('/documents', { type: 'transfer', ...first, items }); toast(t('Draft saved')); await onReady(r.id); })}>{t('Continue')}{items ? ` (${items.length})` : ''}</button></>}>
    {!cat.ready ? <Loading error={cat.error} retry={cat.reload} /> : <>
      <label className={`drop${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]); }}>
        {items ? <FileCheck2 size={30} aria-hidden /> : <FileUp size={30} aria-hidden />}<b>{items ? file : t('Drag a file here')}</b><span>{items ? `${t('File loaded')}: ${items.length}` : t('or click to choose')}</span>
        <input type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={(e) => void read(e.target.files?.[0])} /></label>
      <p className="hint">{t('XLSX or CSV file')}</p>{err && <p className="error" role="alert">{t(err)}</p>}
      <div className="template"><div><b>{t('Not sure how to fill it in?')}</b><small>{t('Download a template with an example.')}</small></div><button className="btn" onClick={() => download('transfer', [['barcode', 'sku', 'qty'], ...cat.products.filter((p) => p.type === 'product' && !p.is_variative && !p.archived).slice(0, 2).map((p) => [p.barcode, p.sku, 1])])}><Download size={16} aria-hidden />{t('Download the template')}</button></div></>}
  </Modal>;
}

/** Loads an Excel or CSV file: into stock at once, or into a draft order to a supplier. */
export function FileDrawer({ mode, onClose, onDone }: { mode: 'import' | 'order'; onClose: () => void; onDone: () => Promise<void> }) {
  const { shop, boot, reload } = useApp(), { act, busy } = useAct(), [rows, setRows] = useState<Any[] | null>(null), [file, setFile] = useState(''), [res, setRes] = useState<Any | null>(null), [err, setErr] = useState('');
  const [at, setAt] = useState(shop), [supplier, setSupplier] = useState(''), [barcodes, setBarcodes] = useState('1'), [skus, setSkus] = useState('1'), [over, setOver] = useState(false);
  const read = async (f?: File) => {
    setErr(''); setRows(null); if (!f) return;
    setFile(f.name);
    try {
      const [head, ...body] = await readTable(f), keys = (head ?? []).map((h) => h.trim().toLowerCase());
      if (!keys.includes('name') || !keys.includes('retail')) throw new Error('The first row must contain the column names from the template');
      setRows(body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()]).filter(([k]) => FIELDS.includes(k!))) as Any).map((r) => { for (const k of ['supply', 'retail', 'qty']) if (r[k]) r[k] = r[k].replace(/[\s\u00a0]/g, '').replace(',', '.'); return r; }));
    } catch (e) { setErr((e as Error).message); }
  };
  const ready = !!rows?.length && (mode === 'import' || !!supplier);
  const load = () => act(async () => { setRes(await post('/products/import', { shop_id: at, rows, options: { barcodes: barcodes === '1', skus: skus === '1', order: mode === 'order' ? { supplier_id: supplier } : undefined } })); await reload(); await onDone(); });
  const yesNo: [string, string][] = [['1', t('Yes')], ['0', t('No')]];
  return <Modal title={t(mode === 'order' ? 'New order from a file' : 'New import from a file')} onClose={onClose} footer={res ? <button className="btn primary" onClick={onClose}>{t('Done')}</button> : <><button className="btn" onClick={onClose}>{t('Go back')}</button><button className="btn primary" disabled={!ready || busy} onClick={load}>{t('Continue')}{rows ? ` (${rows.length})` : ''}</button></>}>
    {res ? <p>{t('New products')}: {res.created}. {t('Already in the catalog')}: {res.existing}. {t(mode === 'order' ? 'Lines in the draft order' : 'Stock added for')}: {res.stocked}.</p> : <>
      <label className={`drop${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]); }}>
        {rows ? <FileCheck2 size={30} aria-hidden /> : <FileUp size={30} aria-hidden />}<b>{rows ? file : t('Drag a file here')}</b><span>{rows ? `${t('File loaded')}: ${rows.length}` : t('or click to choose')}</span>
        <input type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={(e) => void read(e.target.files?.[0])} /></label>
      <p className="hint">{t('XLSX or CSV file')}</p>
      {err && <p className="error" role="alert">{t(err)}</p>}
      <div className="template"><div><b>{t('Not sure how to fill it in?')}</b><small>{t('Download a template with an example.')}</small></div><button className="btn" onClick={() => download('template', [FIELDS, ['Example shirt', '', 'SH-1', 'Shirts', 'Brand', 'Supplier', 'pcs', 50000, 90000, 10]])}><Download size={16} aria-hidden />{t('Download the template')}</button></div>
      <div className="row"><Field label={t('Shop')}><Select value={at} onChange={setAt} options={boot.shops} /></Field>{mode === 'order' && <SupplierField value={supplier} onChange={setSupplier} />}</div>
      <div className="row"><div className="field"><span>{t('Create missing barcodes')}</span><Tabs value={barcodes} onChange={setBarcodes} items={yesNo} /></div><div className="field"><span>{t('Create missing SKUs')}</span><Tabs value={skus} onChange={setSkus} items={yesNo} /></div></div>
      {rows && <Table rows={rows.slice(0, 5)} empty={t('The file has no rows')} cols={['name', 'barcode', 'retail', 'qty'].map((k) => ({ key: k, label: k }))} />}</>}
  </Modal>;
}
