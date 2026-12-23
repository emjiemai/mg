import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Download, Trash2 } from 'lucide-react';
import { t } from './i18n.ts';
import { get, load, num, post, q3, store, type Any } from './lib.ts';
import { Badge, Confirm, Loading, Modal, Photo, ProductSearch, Qty, SearchBox, Table, Tabs, useAct, useApp, useLoad, words } from './ui.tsx';
import { download } from './xlsx.ts';
import { printReport } from './print.tsx';
import { docName } from './warehouse.tsx';
import { lotText, NumbersButton } from './numbers.tsx';

/** One stocktaking on a screen of its own: scan, then look at the result and finish. */
export function Inventory({ id }: { id: string }) {
  const { boot, can, go, toast } = useApp(), { act, busy } = useAct(), local = `doc:stocktaking:${id}`;
  const [d, setD] = useState<Any | null>(null), [err, setErr] = useState<string | null>(null), [screen, setScreen] = useState<'scan' | 'result'>('scan'), [mode, setMode] = useState('scan'), [tab, setTabRaw] = useState('all'), [kept, setKept] = useState<Set<string>>(new Set()), [q, setQ] = useState(''), [ask, setAsk] = useState<string | null>(null), [report, setReport] = useState(false), [unsaved, setUnsaved] = useState(false);
  // A row whose count was touched stays in its list until another list is opened, so it cannot vanish between two digits.
  const setTab = (v: string) => { setTabRaw(v); setKept(new Set()); };
  const cat = useLoad(d ? `/catalog?shop=${d.shop_id}` : null);
  // Saves go one after another, and each sends the whole list, so the last one wins.
  const chain = useRef(Promise.resolve()), latest = useRef<Any | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const save = () => (chain.current = chain.current.catch(() => {}).then(async () => {
    const x = latest.current; if (!x) return;
    await post('/documents', { id: x.id, type: x.type, shop_id: x.shop_id, comment: x.comment, full_count: x.full_count, items: x.items.map((i: Any) => ({ product_id: i.product_id, fact_qty: i.fact_qty || 0, fact_lots: i.fact_lots ?? undefined })) });
    if (latest.current === x) { latest.current = null; setUnsaved(false); await store(local, null).catch(() => {}); }
  }));
  const pull = async () => { try { setD(await get(`/documents/${id}`)); setErr(null); } catch (e) { setErr((e as Error).message); } };
  useEffect(() => {
    void (async () => {
      const saved = await load<Any>(local).catch(() => null);
      try { const r = await get(`/documents/${id}`); if (saved && r.status === 'draft') { setD(saved); latest.current = saved; setUnsaved(true); toast(t('Unsaved changes were restored')); void save().catch(() => {}); } else { setD(r); if (r.status !== 'draft') setScreen('result'); } }
      catch (e) { if (saved) { setD(saved); latest.current = saved; setUnsaved(true); } else setErr((e as Error).message); }
    })();
    return () => { clearTimeout(timer.current); void save().catch(() => {}); };
  }, []);
  if (!d || !cat.data) return <Loading error={err ?? cat.error} retry={() => { void pull(); void cat.reload(); }} />;

  const draft = d.status === 'draft', edit = draft && can('stock.count'), cost = can('products.cost');
  const products: Any[] = cat.data.products, by = new Map(products.map((p) => [p.id, p]));
  const change = (items: Any[]) => {
    const n = { ...d, items }; setD(n); latest.current = n; setUnsaved(true); void store(local, n).catch(() => {});
    clearTimeout(timer.current); timer.current = setTimeout(() => void save().catch((e) => toast(t(e.message), true)), 700);
  };
  // The line a product gets when it is first counted.
  const line = (p: Any, fact_qty: number) => ({ product_id: p.id, name: p.name, barcode: p.barcode, divisible: p.divisible, series: p.series, qty: p.qty, fact_qty, supply: p.supply ?? 0, retail: p.retail });
  const count = (pid: string, fact_qty: any) => change(d.items.some((x: Any) => x.product_id === pid) ? d.items.map((x: Any) => (x.product_id === pid ? { ...x, fact_qty } : x)) : [{ ...line(by.get(pid)!, 0), fact_qty }, ...d.items]);
  const setLots = (pid: string, fact_lots: Any[]) => change(d.items.map((x: Any) => (x.product_id === pid ? { ...x, fact_lots } : x)));
  const add = (p: Any) => {
    const has = d.items.find((i: Any) => i.product_id === p.id);
    if (has) change(d.items.map((i: Any) => (i === has ? { ...i, fact_qty: q3((Number(i.fact_qty) || 0) + (mode === 'scan' ? 1 : 0)) } : i)));
    else change([line(p, 1), ...d.items]);
    setTab('scanned'); setQ('');
  };

  // A full count lists every product; what has stock but has not been counted yet is a shortage.
  const scanned = new Set(d.items.map((i: Any) => i.product_id));
  const missing = draft && d.full_count ? products.filter((p) => p.type === 'product' && !p.is_variative && (!p.archived || p.qty !== 0) && !scanned.has(p.id)).map((p) => ({ product_id: p.id, name: p.name, barcode: p.barcode, divisible: p.divisible, qty: p.qty, fact_qty: 0, supply: p.supply ?? 0, retail: p.retail })) : [];
  const all: Any[] = [...d.items, ...missing].map((i: Any) => { const p = by.get(i.product_id); return { ...i, id: i.product_id, sku: p?.sku, photo: p?.photo, fact: Number(i.fact_qty) || 0, diff: q3((Number(i.fact_qty) || 0) - i.qty) }; });
  // By name, so that a row does not jump elsewhere while its count is being typed.
  const byName = [...all].sort((a, b) => a.name.localeCompare(b.name));
  const lists: Record<string, Any[]> = { scanned: all.filter((i) => i.fact > 0), short: byName.filter((i) => i.diff < 0), extra: byName.filter((i) => i.diff > 0), all: byName };
  const sum = (l: Any[], f: (i: Any) => number) => q3(l.reduce((s, i) => s + f(i), 0));
  const totals: [string, number, boolean?][] = [
    ['Units checked', sum(all, (i) => i.fact)], ['Units short', sum(lists.short!, (i) => -i.diff), true], ['Units extra', sum(lists.extra!, (i) => i.diff)],
    ...(cost ? [['Shortage at supply price', Math.round(sum(lists.short!, (i) => -i.diff * i.supply)), true] as [string, number, boolean]] : []), ['Shortage at retail price', Math.round(sum(lists.short!, (i) => -i.diff * i.retail)), true],
    ...(cost ? [['Surplus at supply price', Math.round(sum(lists.extra!, (i) => i.diff * i.supply))] as [string, number]] : []), ['Surplus at retail price', Math.round(sum(lists.extra!, (i) => i.diff * i.retail))],
  ];
  const w = words(q), rows = (tab === 'scanned' ? all : byName).filter((i) => kept.has(i.id) || lists[tab]!.includes(i)).filter((i) => w.every((x) => `${i.name} ${i.sku ?? ''} ${i.barcode ?? ''}`.toLowerCase().includes(x)));
  const shopName = boot.all_shops.find((s: Any) => s.id === d.shop_id)?.name, sub = `${t(d.full_count ? 'Full stocktaking' : 'Partial stocktaking')} • ${shopName}`;
  const head = [t('Product'), t('Barcode'), t('Expected'), t('Counted'), t('Difference')];
  const cells = (l: Any[]) => l.map((i) => [i.name, i.barcode ?? '', i.qty, i.fact, i.diff]);
  const excel = () => download('stocktaking', [head, ...cells(all)]);

  const table = <><SearchBox value={q} onChange={setQ} placeholder={t('Search the table')} />
    <Table key={tab} rows={rows} empty={t(tab === 'scanned' ? 'Start scanning products' : 'Nothing here yet')} cols={[
      { key: 'photo', label: t('Photo'), wide: true, render: (i) => <Photo id={i.photo} /> }, { key: 'name', label: t('Name') }, { key: 'sku', label: t('SKU'), wide: true, render: (i) => i.sku || '—' }, { key: 'barcode', label: t('Barcode'), wide: true },
      { key: 'qty', label: t('Expected'), right: true, render: (i) => num(i.qty) },
      { key: 'fact', label: t('Counted'), right: true, render: (i) => (edit ? <Qty aria-label={`${t('Counted')}: ${i.name}`} divisible={!!i.divisible} value={i.fact_qty} onChange={(v) => { setKept((k) => new Set(k).add(i.id)); count(i.id, v); }} /> : num(i.fact)) },
      ...(rows.some((i) => i.series) ? [{ key: 'lots', label: t('Numbers'), render: (i: Any) => !i.series ? '—' : edit && i.fact > 0 ? <NumbersButton name={i.name} series={i.series} divisible={!!i.divisible} qty={i.fact} value={i.fact_lots ?? []} onChange={(l) => setLots(i.id, l)} /> : lotText(i.fact_lots) || '—' }] : []),
      { key: 'diff', label: t('Difference'), right: true, render: (i) => <b className={i.diff < 0 ? 'neg' : i.diff > 0 ? 'pos-n' : ''}>{i.diff > 0 ? '+' : ''}{num(i.diff)}</b> },
      ...(edit ? [{ key: 'x', label: '', right: true, render: (i: Any) => scanned.has(i.id) && <button className="icon" aria-label={`${t('Remove')}: ${i.name}`} onClick={() => change(d.items.filter((x: Any) => x.product_id !== i.id))}><Trash2 size={18} /></button> }] : [])]} /></>;

  return <div className="page focus-page">
    <header className="focus-head">
      <button className="btn back" onClick={() => (screen === 'result' && draft ? setScreen('scan') : go('products/inventory'))}><ChevronLeft size={18} aria-hidden />{screen === 'result' && draft && t('Scanning')}</button>
      <div className="grow"><h1>{screen === 'result' ? t('Stocktaking results') : docName(d)}</h1><small>{sub} {!draft && <Badge s={d.status} />} {unsaved && <span className="neg">{t('Not saved yet')}</span>}</small></div>
      {screen === 'scan' ? <button className="btn primary" onClick={() => setScreen('result')}>{t('Results')}<ChevronRight size={18} aria-hidden /></button>
        : edit && <><button className="btn" disabled={busy} onClick={() => setAsk('cancel')}>{t('Cancel the document')}</button><button className="btn primary" disabled={busy || (!d.items.length && !d.full_count)} onClick={() => setAsk('finish')}>{t('Finish')}</button></>}
    </header>
    {screen === 'scan' ? <>
      {edit && <div className="scan-bar"><ProductSearch autoFocus key={mode} products={products} filter={(p) => p.type === 'product'} onPick={add} /><Tabs value={mode} onChange={setMode} items={[['scan', t('Scanning')], ['manual', t('Manual entry')]]} /><button className="btn" aria-label="Excel" title="Excel" onClick={excel}><Download size={18} aria-hidden /></button></div>}
      <Tabs value={tab} onChange={setTab} items={[['scanned', `${t('Scanned')} (${lists.scanned!.length})`], ['short', `${t('Shortage')} (${lists.short!.length})`], ['extra', `${t('Surplus')} (${lists.extra!.length})`], ['all', `${t('All')} (${all.length})`]]} />
      {table}
    </> : <>
      <h2 className="rule">{t('Statistics')}</h2>
      <div className="stat-cards">{totals.map(([l, v, warn]) => <div key={l}><span>{t(l)}</span><b className={warn && v ? 'neg' : ''}>{num(v)}</b></div>)}
        <button onClick={() => setReport(true)}><span>{t('Create a report')}</span><ArrowRight size={22} aria-hidden /></button></div>
      <h2 className="rule">{t('Differences')}</h2>
      <Tabs value={tab === 'extra' ? 'extra' : 'short'} onChange={setTab} items={[['short', `${t('Shortage')} (${lists.short!.length})`], ['extra', `${t('Surplus')} (${lists.extra!.length})`]]} />
      <Table key={tab} rows={lists[tab === 'extra' ? 'extra' : 'short']!} empty={t('Nothing here yet')} cols={[{ key: 'barcode', label: t('Barcode') }, { key: 'name', label: t('Name') }, { key: 'sku', label: t('SKU'), wide: true, render: (i) => i.sku || '—' }, { key: 'diff', label: t('Difference'), right: true, render: (i) => <b className={i.diff < 0 ? 'neg' : 'pos-n'}>{i.diff > 0 ? '+' : ''}{num(i.diff)}</b> }]} />
    </>}
    {report && <ReportChoice onClose={() => setReport(false)} onMake={(goods, format) => {
      const top: [string, number][] = totals.map(([l, v]) => [t(l), v]);
      if (format === 'excel') download('stocktaking', [[docName(d), sub], ...top, ...(goods ? [[], head, ...cells(all)] : [])]);
      else printReport(docName(d), sub, top.map(([k, v]) => [k, num(v)]), goods ? head : [], goods ? cells(all) : []);
    }} />}
    {ask && <Confirm text={t(ask === 'cancel' ? 'Cancel this document? Goods in transit return to the sender.' : d.full_count ? 'Everything that is not in the list will be set to zero.' : 'Stock will be corrected to the counted quantities.')} yes={t(ask === 'cancel' ? 'Cancel the document' : 'Finish')} onClose={() => setAsk(null)} onYes={() => void act(async () => {
      clearTimeout(timer.current); await save(); await post(`/documents/${id}/${ask}`, {}); await store(local, null).catch(() => {});
      if (ask === 'cancel') go('products/inventory'); else { await pull(); await cat.reload(); }
    }, 'Done')} />}
  </div>;
}

function ReportChoice({ onMake, onClose }: { onMake: (goods: boolean, format: 'excel' | 'pdf') => void; onClose: () => void }) {
  const [goods, setGoods] = useState('1'), [format, setFormat] = useState('excel');
  return <Modal center title={t('Create a report')} onClose={onClose} footer={<button className="btn primary" onClick={() => { onClose(); onMake(goods === '1', format as 'excel' | 'pdf'); }}>{t('Create')}</button>}>
    <div className="field"><span>{t('Report kind')}</span><Tabs value={goods} onChange={setGoods} items={[['0', t('Without products')], ['1', t('With products')]]} /></div>
    <div className="field"><span>{t('Report format')}</span><Tabs value={format} onChange={setFormat} items={[['excel', 'Excel'], ['pdf', 'PDF']]} /></div>
  </Modal>;
}
