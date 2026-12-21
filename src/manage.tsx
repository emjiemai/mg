import { useState } from 'react';
import { ArrowDownWideNarrow, ChevronLeft, ChevronRight, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { t } from './i18n.ts';
import { del, num, post, type Any } from './lib.ts';
import { Chips, Confirm, Empty, Field, Modal, SearchBox, Select, Tabs, Text, useAct, useApp, useCatalog, words } from './ui.tsx';

/** Fields every product has. They are listed with the others, and cannot be changed. */
const FIXED = ['Photo', 'Name', 'SKU', 'Barcode', 'Category', 'Brand', 'Supplier', 'Unit', 'Quantity', 'Supply price', 'Price', 'VAT, %', 'Description'];
const KINDS = {
  categories: { tab: 'Categories', name: 'Category name', add: 'New category' },
  attributes: { tab: 'Attributes', name: 'Attribute name', add: 'New attribute' },
  characteristics: { tab: 'Characteristics', name: 'Characteristic name', add: 'New field' },
  brands: { tab: 'Brands', name: 'Brand name', add: 'New brand' },
} as const;
type Kind = keyof typeof KINDS;

/** Categories, the properties variations differ by, extra product fields and brands. */
export function ManageCatalog() {
  const { boot, can, reload, go } = useApp(), cat = useCatalog(), { act, busy } = useAct();
  const [kind, setKind] = useState<Kind>('categories'), [state, setState] = useState('active'), [q, setQ] = useState(''), [page, setPage] = useState(0), [size, setSize] = useState(10);
  const [edit, setEdit] = useState<Any | null>(null), [kill, setKill] = useState<Any | null>(null);
  const k = KINDS[kind], edits = can('products.edit'), fields = kind === 'characteristics';
  const all: Any[] = [...boot[kind], ...(fields ? FIXED.map((name) => ({ id: `fixed:${name}`, name: t(name), fixed: true, deleted: 0 })) : [])];
  const w = words(q), rows = all.filter((r) => !!r.deleted === (state === 'deleted') && w.every((x) => r.name.toLowerCase().includes(x)));
  const pages = Math.max(1, Math.ceil(rows.length / size)), at = Math.min(page, pages - 1), shown = rows.slice(at * size, (at + 1) * size);
  const sold = cat.products.filter((p) => !p.is_variative && !p.archived);
  const used = (r: Any) => sold.filter((p) => (kind === 'categories' ? p.category_id === r.id : kind === 'brands' ? p.brand_id === r.id : r.name in (p.attributes ?? {}))).length;
  const pick = (next: Kind) => { setKind(next); setState('active'); setQ(''); setPage(0); };
  const send = (body: Any, done: string) => act(async () => { await post(`/lists/${kind}`, body); await reload(); await cat.reload(); setEdit(null); }, done);
  const count = (deleted: boolean) => num(all.filter((r) => !!r.deleted === deleted).length);
  return <div className="page">
    <header className="page-head back"><button className="btn round" aria-label={t('Go back')} onClick={() => go('products')}><ChevronLeft size={18} aria-hidden /></button><h1>{t('Manage catalog')}</h1></header>
    <div className="wide-tabs"><Tabs value={kind} onChange={(v) => pick(v as Kind)} items={Object.entries(KINDS).map(([key, x]) => [key, t(x.tab)])} /></div>
    <div className="chips counts" role="group" aria-label={t('Show')}>{([['active', 'Active'], ['deleted', 'Deleted']] as const).map(([v, l]) => <button key={v} aria-pressed={state === v} onClick={() => { setState(v); setPage(0); }}>{t(l)} ({count(v === 'deleted')})</button>)}</div>
    <div className="toolbar"><SearchBox value={q} onChange={(v) => { setQ(v); setPage(0); }} placeholder={t(k.name)} />{edits && <button className="btn primary" onClick={() => setEdit({ name: '' })}><Plus size={18} aria-hidden />{t(k.add)}</button>}</div>
    {!shown.length ? <Empty>{t('Nothing here yet')}</Empty> : <div className="table-wrap"><table className="manage"><thead><tr><th>{t(fields ? 'Field' : 'Name')}</th><th>{t(fields ? 'Type' : 'Number of products')}</th><th className="r">{t('Action')}</th></tr></thead>
      <tbody>{shown.map((r) => <tr key={r.id}><td>{r.name}</td><td>{fields ? t('Text') : <b className={used(r) ? 'used' : 'hint'}>{num(used(r))}</b>}</td>
        <td className="r"><div className="acts">{r.deleted ? <button className="act edit" disabled={!edits || busy} aria-label={`${t('Restore')}: ${r.name}`} title={t('Restore')} onClick={() => send({ id: r.id, deleted: 0 }, 'Saved')}><RotateCcw size={16} aria-hidden /></button> : <>
          <button className="act edit" disabled={!edits || r.fixed} aria-label={`${t('Edit')}: ${r.name}`} title={t('Edit')} onClick={() => setEdit({ ...r })}><Pencil size={16} aria-hidden /></button>
          <button className="act kill" disabled={!edits || r.fixed} aria-label={`${t('Delete')}: ${r.name}`} title={t('Delete')} onClick={() => setKill(r)}><Trash2 size={16} aria-hidden /></button></>}</div></td></tr>)}</tbody></table></div>}
    <footer className="pager">
      <nav aria-label={t('Pages')}><button aria-label={t('Previous page')} disabled={!at} onClick={() => setPage(at - 1)}><ChevronLeft size={16} aria-hidden /></button>
        {Array.from({ length: pages }, (_, i) => <button key={i} aria-current={i === at ? 'page' : undefined} onClick={() => setPage(i)}>{i + 1}</button>)}
        <button aria-label={t('Next page')} disabled={at >= pages - 1} onClick={() => setPage(at + 1)}><ChevronRight size={16} aria-hidden /></button></nav>
      <label className="per"><ArrowDownWideNarrow size={16} aria-hidden /><select aria-label={t('Rows per page')} value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(0); }}>{[10, 20, 50].map((n) => <option key={n} value={n}>{t('Show')}: {n}</option>)}</select></label>
    </footer>
    {edit && <Modal title={t(edit.id ? 'Edit' : k.add)} onClose={() => setEdit(null)} footer={<button className="btn primary" disabled={busy || !edit.name.trim()} onClick={() => send({ id: edit.id, name: edit.name, ...(kind === 'categories' ? { parent_id: edit.parent_id ?? null } : {}) }, 'Saved')}>{t('Save')}</button>}>
      <Field label={t(k.name)}><Text autoFocus value={edit.name} onChange={(name) => setEdit({ ...edit, name })} /></Field>
      {kind === 'categories' && <Field label={t('Inside')}><Select value={edit.parent_id} onChange={(parent_id) => setEdit({ ...edit, parent_id })} options={boot.categories.filter((c: Any) => c.id !== edit.id && !c.deleted)} empty={t('Top level')} /></Field>}</Modal>}
    {kill && <Confirm text={`${t('Delete')} “${kill.name}”? ${t('It can be restored from the deleted list.')}`} yes={t('Delete')} onClose={() => setKill(null)} onYes={() => act(async () => { await del(`/lists/${kind}/${kill.id}`); await reload(); }, 'Deleted')} />}
  </div>;
}
