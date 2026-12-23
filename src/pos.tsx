import { useEffect, useMemo, useRef, useState } from 'react';
import { Banknote, ChevronLeft, CreditCard, HandCoins, History, MessageSquarePlus, Minus, Pause, QrCode, Plus, Search, Trash2, UserRound, X } from 'lucide-react';
import { priceCart, typedOnly, type Manual, type Promo, type Quote } from '../shared/pricing.ts';
import { t } from './i18n.ts';
import { ApiError, dateTime, del, enqueue, get, load, localDay, num, post, q3, qs, store, uuid, type Any } from './lib.ts';
import { Confirm, Empty, Field, Loading, matches, Modal, Money, Photo, Qty, ScanButton, Scanner, Select, Tabs, Text, useAct, useApp, words, outcome } from './ui.tsx';
import { CustomerForm } from './customers.tsx';
import { printReceipt } from './print.tsx';
import { lotsOut, lotText, Numbers, type Lot } from './numbers.tsx';

type Line = { product_id: string; qty: number | ''; lots?: Lot[]; seller_id?: string; manual?: Manual | null };
export type Cart = { ref: string; lines: Line[]; customer: Any | null; promo: string; manual: Manual | null; comment: string; held_id?: string | null; returns?: { number: number; items: { item_id: string; qty: number; name: string; lots?: Lot[] }[] } | null };
export const newCart = (): Cart => ({ ref: uuid(), lines: [], customer: null, promo: '', manual: null, comment: '' });
type Catalog = { shop: string; products: Any[]; promos: Promo[]; at: string };

export function Pos() {
  const { boot, shop, setShop, can, toast, online, reload } = useApp();
  const tills = boot.cashboxes.filter((b: Any) => b.shop_id === shop && b.active), [tillId, setTillId] = useState(localStorage.getItem('till') ?? '');
  const till = tills.find((b: Any) => b.id === tillId) ?? tills[0];
  const [cat, setCat] = useState<Catalog | null>(null), [err, setErr] = useState<string | null>(null);
  const [cart, setCart] = useState<Cart>(newCart), [ready, setReady] = useState(false);
  const [q, setQ] = useState(''), [dlg, setDlg] = useState<string | null>(null), [line, setLine] = useState<number | null>(null), client = useRef<HTMLButtonElement>(null), rebate = useRef<HTMLInputElement>(null), keys = useRef<(e: KeyboardEvent) => void>(() => {});
  const [quote, setQuote] = useState<Any | null>(null), [quoteErr, setQuoteErr] = useState(''), box = useRef<HTMLInputElement>(null);

  const refresh = async () => {
    setErr(null);
    try { const c = await get(`/catalog${qs({ shop })}`); setCat(c); await store(`catalog:${shop}`, c).catch(() => {}); }
    catch (e) { const c = (e as ApiError).offline ? await load<Catalog>(`catalog:${shop}`).catch(() => null) : null; if (c) setCat(c); else setErr((e as Error).message); }
  };
  // The open receipt is kept on the device, so a reload or a power cut does not lose it.
  useEffect(() => { let on = true; setReady(false); setCat(null); void refresh(); void load<Cart>(`cart:${shop}`).catch(() => null).then((c) => { if (on) { setCart(c ?? newCart()); setReady(true); } }); return () => { on = false; }; }, [shop]);
  useEffect(() => { if (ready) void store(`cart:${shop}`, cart).catch(() => {}); }, [cart, ready]);

  // Shortcuts: / search, J customer, K discount, L pay, O hold.
  useEffect(() => { const h = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', h); return () => removeEventListener('keydown', h); }, []);

  const by = useMemo(() => new Map((cat?.products ?? []).map((p) => [p.id, p])), [cat]);
  const stocked = (p: Any) => (p.type === 'product' ? q3(p.qty - p.held) : null);
  const lines = cart.lines.filter((l) => by.has(l.product_id));
  // full: before the discount on the whole receipt, which is what the cashier takes the sum to pay from.
  const [local, full] = useMemo(() => [cart.manual, null].map((cartManual) => priceCart(lines.map((l) => { const p = by.get(l.product_id)!; return { product_id: p.id, parent_id: p.parent_id, category_id: p.category_id, qty: Number(l.qty) || 0, price: p.retail, manual: l.manual }; }),
    { promos: typedOnly(cat?.promos ?? []), shopId: shop, now: new Date().toISOString(), code: cart.promo, cartManual })) as [Quote, Quote], [cart, by, cat, shop]);
  const saleBody = () => ({
    client_ref: cart.ref, cashbox_id: till?.id, held_id: cart.held_id, customer_id: cart.customer?.id ?? null, promo_code: cart.promo || null, comment: cart.comment, cart_manual: cart.manual,
    lines: lines.map((l) => ({ product_id: l.product_id, qty: Number(l.qty), seller_id: l.seller_id || boot.user.id, manual: l.manual ?? null, lots: lotsOut(by.get(l.product_id)!, Number(l.qty), l.lots).lots })), returns: cart.returns?.items.map(({ item_id, qty, lots }) => ({ item_id, qty, lots })) ?? [],
  });
  const badQty = lines.some((l) => !(Number(l.qty) > 0));
  // More than the shop has cannot be sold, with or without a connection. A held receipt has its goods reserved, and an exchange first puts goods back, so those are left to the server.
  const short = cart.held_id || cart.returns ? [] : lines.map((l) => by.get(l.product_id)!).filter((p, i) => { const left = stocked(p); return left !== null && Number(lines[i]!.qty) > left; }), shortKey = short.map((p) => p.id).join();
  // An exchange may put back the very number that is sold again, so there the server decides.
  const unnamed = cart.returns ? [] : lines.filter((l) => !lotsOut(by.get(l.product_id)!, Number(l.qty), l.lots).ok).map((l) => by.get(l.product_id)!);
  // Goods may have arrived since the list was loaded, so it is loaded again before the cashier is turned away.
  useEffect(() => { if (shortKey && online) void refresh(); }, [shortKey]);
  // The server has the last word on what is due.
  useEffect(() => {
    if (!till || badQty || (!lines.length && !cart.returns) || !online) { setQuote(null); setQuoteErr(''); return; }
    let on = true;
    const id = setTimeout(async () => { try { const r = await post('/sales/quote', saleBody()); if (on) { setQuote(r); setQuoteErr(''); } } catch (e) { if (on) { setQuote(null); setQuoteErr((e as ApiError).offline ? '' : (e as Error).message); } } }, 200);
    setQuote(null);
    return () => { on = false; clearTimeout(id); };
  }, [cart, till?.id, cat, online]);

  const due = quote?.due ?? (cart.returns ? null : local.total);
  const add = (p: Any) => {
    const has = cart.lines.find((l) => l.product_id === p.id);
    const want = Number(has?.qty || 0) + 1, left = stocked(p);
    if (left !== null && want > left && !cart.held_id) toast(`${t('Not enough stock')}: ${p.name}`, true);
    setCart((c) => ({ ...c, lines: has ? c.lines.map((l) => (l.product_id === p.id ? { ...l, qty: q3(Number(l.qty || 0) + 1) } : l)) : [...c.lines, { product_id: p.id, qty: 1 }] }));
  };
  const setLineAt = (id: string, x: Partial<Line>) => setCart((c) => ({ ...c, lines: c.lines.map((l) => (l.product_id === id ? { ...l, ...x } : l)) }));
  const remove = (id: string) => setCart((c) => ({ ...c, lines: c.lines.filter((l) => l.product_id !== id) }));
  const scan = (code: string) => {
    // A scanned serial or batch number names both the product and the unit.
    const own = cat?.products.find((x) => !x.archived && x.lots?.some((l: Lot) => l.code === code.trim()));
    if (own && !cat!.products.some((x) => x.barcode === code.trim())) {
      const has = cart.lines.find((l) => l.product_id === own.id), was = has?.lots ?? [], at = was.find((l) => l.code === code.trim());
      setQ('');
      if (at && own.series === 1) { toast(`${t('This number is already in the list')}: ${code.trim()}`, true); return true; }
      const lots = at ? was.map((l) => (l === at ? { ...l, qty: q3(l.qty + 1) } : l)) : [...was, { code: code.trim(), qty: 1 }], qty = Math.max(Number(has?.qty) || 0, q3(lots.reduce((s, l) => s + l.qty, 0)));
      if (has) setLineAt(own.id, { lots, qty }); else setCart((c) => ({ ...c, lines: [...c.lines, { product_id: own.id, qty, lots }] }));
      return true;
    }
    const p = cat?.products.find((x) => x.barcode === code.trim() && !x.is_variative && !x.archived); if (p) { add(p); setQ(''); } return !!p; };

  const hits = useMemo(() => {
    const w = words(q);
    return w.length ? (cat?.products ?? []).filter((p) => !p.is_variative && !p.archived && matches(p, w)).slice(0, 8) : [];
  }, [cat, q]);

  if (!cat) return <Loading error={err} retry={refresh} />;
  if (!till) return <Empty>{t('This shop has no till. Add one in Settings.')}</Empty>;

  const count = q3(lines.reduce((s, l) => s + (Number(l.qty) || 0), 0));
  const canPay = (lines.length > 0 || !!cart.returns) && !(cart.returns && !cart.comment.trim()) && !badQty && !short.length && !unnamed.length && !quoteErr && due !== null && (!online || !!quote);
  const holding = lines.length > 0 && !cart.returns;
  const pick = (p: Any) => { add(p); setQ(''); box.current?.focus(); };
  const rebateType = cart.manual?.type ?? 'percent';
  keys.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as Element).tagName) || document.querySelector('dialog[open]')) return;
    const k = e.code;
    if (k === 'Slash') box.current?.focus(); else if (k === 'KeyJ') client.current?.click(); else if (k === 'KeyK') rebate.current?.focus(); else if (k === 'KeyL' && canPay) setDlg('pay'); else if (k === 'KeyO' && holding && online) setDlg('hold'); else return;
    e.preventDefault();
  };
  return (
    <div className="pos">
      <section className="shelf">
        <div className="shelf-top">
          <div className="picker grow">
            <div className="search big"><Search size={18} aria-hidden /><input ref={box} autoFocus type="search" value={q} placeholder={t('Scan or search')} aria-label={t('Scan or search')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !scan(q)) { if (hits.length === 1) pick(hits[0]); else if (q.trim() && !hits.length) toast(t('Nothing found'), true); } }} /><ScanButton onClick={() => setDlg('scan')} /></div>
            {hits.length > 0 && <ul className="hits">{hits.map((p) => { const left = stocked(p); return <li key={p.id}><button onClick={() => pick(p)}><span>{p.name}<small>{p.barcode}</small></span><span className="r"><b>{num(p.retail)}</b><small className={left !== null && left <= 0 ? 'neg' : ''}>{left === null ? t(p.type === 'bundle' ? 'Bundle' : 'Service') : `${num(left)} ${t(p.unit)}`}</small></span></button></li>; })}</ul>}
          </div>
          <button className="btn square" disabled={!online} title={t('Held receipts')} aria-label={t('Held receipts')} onClick={() => setDlg('held')}><History size={20} aria-hidden /></button>
          {tills.length > 1 && <Select aria-label={t('Till')} value={till.id} options={tills} onChange={(v) => { localStorage.setItem('till', v); setTillId(v); }} />}
        </div>
        <div className="cart-head"><h1>{t('Cart')}</h1><span className="count">{num(count)}</span>{(lines.length > 0 || cart.returns) && <button className="btn" onClick={() => setDlg('clear')}><Trash2 size={16} aria-hidden />{t('Clear')}</button>}</div>
        <div className="basket">
          <ul className="lines">
            {cart.returns && <li className="ret"><b>{t('Return from receipt')} #{cart.returns.number}</b>{cart.returns.items.map((r) => <div key={r.item_id}><span>{r.name}</span><span>× {num(r.qty)}</span></div>)}<Field label={`${t('Why are the goods coming back?')} *`}><Text value={cart.comment} onChange={(comment) => setCart({ ...cart, comment })} /></Field><button className="link" onClick={() => setCart({ ...cart, returns: null })}>{t('Remove the return')}</button></li>}
            {lines.map((l, i) => {
              const p = by.get(l.product_id)!, x = local.lines[i], left = stocked(p);
              return (
                <li key={l.product_id}>
                  <Photo id={p.photo} />
                  <button className="line-name" onClick={() => setLine(i)}><span>{p.name}</span><small>{num(p.retail)}{x.base !== x.total && <em> −{num(x.base - x.total)}</em>}{left !== null && Number(l.qty) > left && !cart.held_id && <strong> {t('In stock')}: {num(left)}</strong>}{p.series > 0 && (() => { const out = lotsOut(p, Number(l.qty), l.lots); return <>{out.lots.length > 0 && <span> · {lotText(out.lots)}</span>}{!out.ok && <strong> {t('Choose the numbers')}</strong>}</>; })()}</small></button>
                  <div className="stepper"><button aria-label={t('Less')} onClick={() => (Number(l.qty) > 1 ? setLineAt(p.id, { qty: q3(Number(l.qty) - 1) }) : remove(p.id))}>{Number(l.qty) > 1 ? <Minus size={16} /> : <Trash2 size={16} />}</button><Qty aria-label={`${t('Quantity')}: ${p.name}`} value={l.qty} divisible={!!p.divisible} onChange={(qty) => setLineAt(p.id, { qty })} /><button aria-label={t('More of this')} onClick={() => setLineAt(p.id, { qty: q3(Number(l.qty || 0) + 1) })}><Plus size={16} /></button></div>
                  <b className="sum">{num(x.total)}</b>
                </li>
              );
            })}
          </ul>
          {!lines.length && !cart.returns && <div className="basket-empty"><b>{t('The cart is empty')}</b><p>{t('Press “/” to search for products, or scan them')}</p></div>}
        </div>
      </section>
      <aside className="checkout" aria-label={t('Receipt')}>
        <div className="box-head"><span>{t('Customer')} <kbd>J</kbd></span></div>
        <div className="row"><button ref={client} className="btn grow left" onClick={() => setDlg('customer')}><UserRound size={18} aria-hidden /><span className="cut">{cart.customer ? cart.customer.name : t('Name, phone or card')}</span>{!!cart.customer && cart.customer.loyalty?.percent > 0 && <small>{cart.customer.loyalty.percent}%</small>}</button>
          {cart.customer && <button className="icon" aria-label={t('Remove customer')} onClick={() => setCart({ ...cart, customer: null })}><X size={18} /></button>}</div>
        <div className="box-head"><span>{t('Discount')} <kbd>K</kbd></span><button className="link" onClick={() => setDlg('discount')}>{cart.promo || t('Promo code')}</button></div>
        {can('sales.discount') && <><div className="row">{rebateType === 'amount' ? <SumToPay inputRef={rebate} className="grow" before={full.total} off={cart.manual?.value ?? 0} onChange={(value) => setCart({ ...cart, manual: { type: 'amount', value } })} /> : <input ref={rebate} className="grow" inputMode="decimal" aria-label={t('Discount')} placeholder={t('Enter a discount')} value={cart.manual?.value || ''} onChange={(e) => { const v = Number(e.target.value.replace(/\D/g, '')); setCart({ ...cart, manual: v ? { type: rebateType, value: Math.min(100, v) } : null }); }} />}
          <Tabs value={rebateType} onChange={(type) => setCart({ ...cart, manual: { type: type as Manual['type'], value: 0 } })} items={[['percent', '%'], ['amount', 'UZS']]} /></div>
        <div className="quick">{[15, 30, 50, 75].map((v) => <button key={v} aria-pressed={rebateType === 'percent' && cart.manual?.value === v} onClick={() => setCart({ ...cart, manual: cart.manual?.type === 'percent' && cart.manual.value === v ? null : { type: 'percent', value: v } })}>{v}%</button>)}</div></>}
        <button className="btn note-btn" onClick={() => setDlg('discount')}><MessageSquarePlus size={18} aria-hidden /><span className="cut">{cart.comment || t('Add a note')}</span></button>
        <div className="totals-box">
          <dl><div><dt>{t('Subtotal')}</dt><dd>{num(local.subtotal)} UZS</dd></div><div><dt>{t('Discount')}</dt><dd>{num(local.discount)} UZS</dd></div>
            {!!quote && quote.returned > 0 && <div><dt>{t('Returned goods')}</dt><dd>−{num(quote.returned)}</dd></div>}{!!quote && quote.returned_cashback > 0 && <div><dt>{t('Back to cashback')}</dt><dd>{num(quote.returned_cashback)}</dd></div>}{!!quote && quote.returned_debt > 0 && <div><dt>{t('Taken off the debt')}</dt><dd>{num(quote.returned_debt)}</dd></div>}</dl>
          {short.map((p) => <p className="error" role="alert" key={p.id}>{t(`Not enough stock: ${p.name} (available ${Math.max(0, stocked(p)!)})`)}</p>)}
          {!short.length && unnamed.map((p) => <p className="error" role="alert" key={p.id}>{t(`Enter the numbers: ${p.name}`)} <button className="link" onClick={() => setLine(lines.findIndex((l) => l.product_id === p.id))}>{t('Choose the numbers')}</button></p>)}
          {quoteErr && <p className="error" role="alert">{t(quoteErr)}</p>}
          <button className="btn primary pay" disabled={!canPay} onClick={() => setDlg('pay')}><span>{t(due !== null && due < 0 ? 'Give back' : 'Pay')} <kbd>L</kbd></span><b>{due === null ? '…' : num(Math.abs(due))} UZS</b></button>
          <button className="btn hold" disabled={!holding || !online} onClick={() => setDlg('hold')}><Pause size={16} aria-hidden />{t('Hold')} <kbd>O</kbd></button>
        </div>
      </aside>

      {dlg === 'scan' && <Scanner onClose={() => setDlg(null)} onCode={(c) => { setDlg(null); if (!scan(c)) toast(`${t('Nothing found')}: ${c}`, true); }} />}
      {dlg === 'clear' && <Confirm text={t('Clear this receipt?')} yes={t('Clear')} onClose={() => setDlg(null)} onYes={() => setCart(newCart())} />}
      {dlg === 'customer' && <PickCustomer onClose={() => setDlg(null)} onPick={(customer) => { setCart({ ...cart, customer }); setDlg(null); }} />}
      {dlg === 'discount' && <Discount cart={cart} before={full.total} onClose={() => setDlg(null)} onSave={(x) => { setCart({ ...cart, ...x }); setDlg(null); }} />}
      {dlg === 'pay' && due !== null && <Pay due={due} cart={cart} quote={quote} shopName={boot.all_shops.find((x: Any) => x.id === shop)?.name ?? ''} items={lines.map((l, i) => ({ name: by.get(l.product_id)!.name, price: by.get(l.product_id)!.retail, qty: Number(l.qty) || 0, total: local.lines[i]!.total }))} onClose={() => setDlg(null)} onHold={lines.length && !cart.returns && online ? () => setDlg('hold') : undefined} onPay={async (pay) => {
        const body = { ...saleBody(), ...pay };
        const finish = () => { setCart(newCart()); setDlg(null); void refresh(); setTimeout(() => box.current?.focus(), 50); };
        try { const r = await post('/sales', body); finish(); return { id: r.id, number: r.number, sap: r.sap }; }
        catch (e) {
          if (!(e as ApiError).offline || cart.returns || pay.cashback || pay.gift || pay.debt) throw e;
          await enqueue({ sale: { ...body, lines: body.lines.map((l) => ({ ...l, price: by.get(l.product_id)!.retail })), offline: { at: new Date().toISOString() } }, user_id: boot.user.id, total: due });
          const sold = new Map(lines.map((l) => [l.product_id, Number(l.qty)]));
          const next = { ...cat, products: cat.products.map((p) => (sold.has(p.id) && p.type === 'product' ? { ...p, qty: q3(p.qty - sold.get(p.id)!), lots: (p.lots ?? []).map((x: Lot) => ({ ...x, qty: q3(x.qty - (body.lines.find((l) => l.product_id === p.id)?.lots.find((y) => y.code === x.code)?.qty ?? 0)) })).filter((x: Lot) => x.qty > 0) } : p)) };
          setCat(next); await store(`catalog:${shop}`, next).catch(() => {});
          dispatchEvent(new Event('sale-queued')); setCart(newCart()); setDlg(null);
          return { id: null, number: null };
        }
      }} />}
      {dlg === 'hold' && <Hold cart={cart} shop={shop} onClose={() => setDlg(null)} onDone={() => { setCart(newCart()); setDlg(null); void refresh(); }} />}
      {dlg === 'held' && <Held shop={shop} onClose={() => setDlg(null)} onPick={(h) => { setCart({ ...newCart(), ...h.cart, held_id: h.id, ref: uuid() }); setDlg(null); }} />}
      {line !== null && lines[line] && <LineEdit line={lines[line]} before={full.lines[line]!.total + full.lines[line]!.manual} product={by.get(lines[line].product_id)!} onClose={() => setLine(null)} onSave={(x) => { setLineAt(lines[line].product_id, x); setLine(null); }} />}
    </div>
  );
}


function PickCustomer({ onPick, onClose }: { onPick: (c: Any) => void; onClose: () => void }) {
  const [s, setS] = useState(''), [list, setList] = useState<Any[] | null>(null), [err, setErr] = useState(''), [add, setAdd] = useState(false), { can } = useApp();
  useEffect(() => { let on = true; const id = setTimeout(() => get(`/customers${qs({ q: s, limit: 20 })}`).then((r) => { if (on) { setList(r); setErr(''); } }, (e) => on && setErr(e.message)), 200); return () => { on = false; clearTimeout(id); }; }, [s]);
  if (add) return <CustomerForm initial={/\d{5}/.test(s) ? { phone: s } : { name: s }} onClose={() => setAdd(false)} onSaved={async (id) => { onPick(await get(`/customers/${id}`)); }} />;
  return <Modal title={t('Customer')} onClose={onClose} footer={can('customers.edit') && <button className="btn" onClick={() => setAdd(true)}><Plus size={16} aria-hidden />{t('New customer')}</button>}>
    <Text autoFocus type="search" value={s} onChange={setS} placeholder={t('Name, phone or card')} aria-label={t('Name, phone or card')} />
    {err ? <p className="error">{t(err)}</p> : !list ? <Loading /> : <ul className="hits static">{list.map((c) => <li key={c.id}><button onClick={() => onPick(c)}><span>{c.name}<small>{c.phone}</small></span><small>{c.debt > 0 ? `${t('Debt')} ${num(c.debt)}` : c.cashback > 0 ? `${t('Cashback')} ${num(c.cashback)}` : ''}</small></button></li>)}{!list.length && <li className="hint">{t('Nothing found')}</li>}</ul>}
  </Modal>;
}

/** A discount typed the way it is agreed: the cashier writes what the customer pays, and the rest is the discount. The discount is what is kept, so goods added later are not given away. */
function SumToPay({ before, off, onChange, inputRef, className = '' }: { before: number; off: number; onChange: (off: number) => void; inputRef?: React.Ref<HTMLInputElement>; className?: string }) {
  const [typed, setTyped] = useState<number | '' | null>(null), shown = typed ?? (off ? Math.max(0, before - off) : '');
  return <input ref={inputRef} inputMode="numeric" autoComplete="off" className={`num ${className}`} aria-label={t('Sum to pay')} placeholder={t('Sum to pay')} value={shown === '' ? '' : num(shown)} onFocus={(e) => e.target.select()} onBlur={() => setTyped(null)}
    onChange={(e) => { const d = e.target.value.replace(/\D/g, '').slice(0, 13), v = d ? Number(d) : ''; setTyped(v); onChange(v === '' ? 0 : Math.max(0, before - v)); }} />;
}
function ManualInput({ value, before, onChange }: { value: Manual | null | undefined; before: number; onChange: (m: Manual | null) => void }) {
  const type = value?.type ?? 'percent';
  return <div className="row"><Select aria-label={t('Discount type')} value={type} options={[{ id: 'percent', name: '%' }, { id: 'amount', name: 'UZS' }]} onChange={(v) => onChange({ type: v as any, value: 0 })} />
    {type === 'percent' ? <Qty aria-label={t('Discount')} value={value?.value || ''} onChange={(v) => onChange(v ? { type, value: Math.min(100, v) } : null)} /> : <SumToPay before={before} off={value?.value ?? 0} onChange={(v) => onChange({ type, value: v })} />}</div>;
}
function Discount({ cart, before, onSave, onClose }: { cart: Cart; before: number; onSave: (x: Partial<Cart>) => void; onClose: () => void }) {
  const { can } = useApp(), [m, setM] = useState(cart.manual), [promo, setPromo] = useState(cart.promo), [comment, setComment] = useState(cart.comment);
  return <Modal title={t('Discount')} onClose={onClose} footer={<button className="btn primary" onClick={() => onSave({ manual: m?.value ? m : null, promo: promo.trim(), comment })}>{t('Apply')}</button>}>
    <Field label={t('Promo code')}><Text value={promo} onChange={setPromo} autoCapitalize="characters" /></Field>
    {can('sales.discount') && <Field label={t('Discount on the whole receipt')}><ManualInput before={before} value={m} onChange={setM} /></Field>}
    <Field label={t('Comment')}><Text value={comment} onChange={setComment} /></Field>
  </Modal>;
}
function LineEdit({ line, before, product, onSave, onClose }: { line: Line; before: number; product: Any; onSave: (x: Partial<Line>) => void; onClose: () => void }) {
  const { boot, can } = useApp(), [m, setM] = useState(line.manual), [seller, setSeller] = useState(line.seller_id ?? boot.user.id), [lots, setLots] = useState<Lot[]>(() => lotsOut(product, Number(line.qty), line.lots).lots);
  return <Modal title={product.name} onClose={onClose} footer={<button className="btn primary" onClick={() => onSave({ manual: m?.value ? m : null, seller_id: seller, ...(product.series ? { lots } : {}) })}>{t('Apply')}</button>}>
    {product.series > 0 && <Numbers series={product.series} divisible={!!product.divisible} qty={Number(line.qty) || 0} from={product.lots ?? []} value={lots} onChange={setLots} />}
    <Field label={t('Seller')}><Select value={seller} onChange={setSeller} options={boot.users} /></Field>
    {can('sales.discount') && <Field label={t('Discount on this item')}><ManualInput before={before} value={m} onChange={setM} /></Field>}
  </Modal>;
}
function Hold({ cart, shop, onDone, onClose }: { cart: Cart; shop: string; onDone: () => void; onClose: () => void }) {
  const [until, setUntil] = useState(''), [comment, setComment] = useState(cart.comment), { act, busy } = useAct();
  return <Modal title={t('Hold the receipt')} onClose={onClose} footer={<button className="btn primary" disabled={busy} onClick={() => act(async () => { await post('/held', { shop_id: shop, cart, until: until || null, comment, replaces: cart.held_id }); onDone(); }, 'Receipt held')}>{t('Hold')}</button>}>
    <p>{t('The goods are reserved until you finish or delete the held receipt.')}</p>
    <Field label={t('Keep until')}><Text type="date" min={localDay()} value={until} onChange={setUntil} /></Field><Field label={t('Comment')}><Text value={comment} onChange={setComment} /></Field>
  </Modal>;
}
function Held({ shop, onPick, onClose }: { shop: string; onPick: (h: Any) => void; onClose: () => void }) {
  const [list, setList] = useState<Any[] | null>(null), [err, setErr] = useState<string | null>(null), [kill, setKill] = useState<Any | null>(null), { act } = useAct();
  const pull = () => get(`/held${qs({ shop })}`).then(setList, (e) => setErr(e.message));
  useEffect(() => { void pull(); }, []);
  return <Modal title={t('Held receipts')} onClose={onClose}>{!list ? <Loading error={err} /> : !list.length ? <Empty>{t('No held receipts')}</Empty> : <ul className="hits static">{list.map((h) => <li key={h.id} className="row"><button onClick={() => onPick(h)}><span>#{h.number} {h.customer ?? ''}<small>{dateTime(h.at)} · {h.user}{h.until ? ` · ${t('until')} ${h.until.split('-').reverse().join('.')}` : ''}{h.comment ? ` · ${h.comment}` : ''}</small></span><b>{h.cart.lines.length}</b></button><button className="icon" aria-label={t('Delete')} onClick={() => setKill(h)}><Trash2 size={18} /></button></li>)}</ul>}
    {kill && <Confirm text={`${t('Delete held receipt')} #${kill.number}?`} yes={t('Delete')} onClose={() => setKill(null)} onYes={() => act(async () => { await del(`/held/${kill.id}`); await pull(); })} />}</Modal>;
}

const payIcon = (p: Any) => (p.is_cash ? Banknote : /click|payme|paynet|uzum|apelsin|qr/i.test(p.name) ? QrCode : CreditCard);
/**
 * The receipt on the left, the ways to pay on the right. A tap adds a way holding what is left to pay;
 * type a part of it, tap a second way, and the rest goes there.
 */
function Pay({ due, cart, quote, shopName, items, onPay, onHold, onClose }: { due: number; cart: Cart; quote: Any | null; shopName: string; items: Any[]; onPay: (p: Any) => Promise<{ id: string | null; number: number | null; sap?: Any | null }>; onHold?: () => void; onClose: () => void }) {
  const { boot, can, toast, done, online } = useApp(), types = boot.payment_types.filter((p: Any) => p.active), refund = due < 0, total = Math.abs(due);
  const [amt, setAmt] = useState<Record<string, number | ''>>({}), [cashback, setCashback] = useState<number | ''>(''), [gift, setGift] = useState<Any | null>(null), [code, setCode] = useState(''), [dueDate, setDueDate] = useState(''), [print, setPrint] = useState(localStorage.getItem('print') !== '0');
  // The way that was given "the rest" keeps following it until its own sum is typed.
  const [auto, setAuto] = useState('');
  const { act, busy } = useAct();
  const bonus = (cashback || 0) + (gift?.use || 0), rest = Math.max(0, total - bonus);
  const chosen = Object.keys(amt), typed = chosen.reduce((s, k) => s + (k === auto ? 0 : amt[k] || 0), 0);
  const value = (k: string) => (k === auto ? Math.max(0, rest - typed) : amt[k] || 0);
  const entered = chosen.reduce((s, k) => s + value(k), 0), left = total - entered - bonus;
  // Only cash can be more than the total: the rest is change.
  const backOf: Record<string, number> = {}; let change = 0;
  if (left < 0 && !refund) for (const p of types) if (p.is_cash && p.id in amt) { const x = Math.min(-left - change, value(p.id)); backOf[p.id] = x; change += x; }
  const ok = left + change === 0;
  const canOwe = !refund && online && can('sales.debt'), balance = quote?.cashback_balance ?? 0, credit = 'debt' in amt ? value('debt') : 0;
  const ways: Any[] = [...types.map((p: Any) => ({ id: p.id, name: t(p.name), icon: payIcon(p) })), ...(canOwe ? [{ id: 'debt', name: t('On credit'), icon: HandCoins, off: !cart.customer }] : [])];
  // A single way still holding everything is simply swapped for the one tapped.
  const swap = chosen.length === 1 && chosen[0] === auto;
  const blocked = (w: Any) => w.off || w.id in amt || (!swap && rest - entered <= 0);
  const tap = (w: Any) => {
    if (!total || blocked(w)) return;
    setAmt(swap ? { [w.id]: 0 } : { ...amt, ...(auto ? { [auto]: value(auto) } : {}), [w.id]: 0 }); setAuto(w.id);
  };
  const type = (k: string, v: number | '') => { setAmt({ ...amt, [k]: v }); if (auto === k) setAuto(''); };
  const drop = (k: string) => { const { [k]: _, ...others } = amt; setAmt(others); if (auto === k) setAuto(''); };
  // F1, F2, … pick the ways in the order shown.
  const keys = useRef(tap); keys.current = tap;
  const list = useRef(ways); list.current = ways;
  useEffect(() => {
    const h = (e: KeyboardEvent) => { const n = /^F([1-9]|1[01])$/.exec(e.key); const w = n && list.current[Number(n[1]) - 1]; if (w) { e.preventDefault(); keys.current(w); } };
    addEventListener('keydown', h); return () => removeEventListener('keydown', h);
  }, []);
  const submit = () => act(async () => {
    const payments = chosen.filter((k) => k !== 'debt').map((id) => ({ payment_type_id: id, amount: (value(id) - (backOf[id] ?? 0)) * (refund ? -1 : 1) })).filter((p) => p.amount);
    const r = await onPay({ payments, cashback: cashback || 0, gift: gift?.use ? { code: gift.code, amount: gift.use } : null, debt: credit ? { amount: credit, due_date: dueDate || null } : null });
    const saved = outcome(r.sap), paid = change ? [`${t('Change')}: ${num(change)} UZS`] : [];
    if (r.number) done(t(refund ? 'Refund recorded' : 'Payment received'), [...saved.lines, `${t('Receipt')} #${r.number}`, ...paid].join('\n'), saved.warn);
    else done(t('Sale saved on this device'), [t('There is no connection. It will be sent by itself.'), ...paid].join('\n'), true);
    // The print window stops the page, so the success card is let in first.
    if (print && r.id) void Promise.all([get(`/sales/${r.id}`), new Promise((ok) => setTimeout(ok, 900))]).then(([o]) => printReceipt(o, boot)).catch(() => toast(t('The receipt could not be printed'), true));
  }, undefined, refund ? 'Recording the refund…' : 'Processing the payment…');
  const full = items.reduce((s, i) => s + Math.round(i.price * i.qty), 0), off = items.reduce((s, i) => s + Math.round(i.price * i.qty) - i.total, 0);
  const row = (k: string, v: number, strong?: boolean) => <p className={strong ? 'strong' : ''} key={k}><span>{k}</span><span>{num(v)} UZS</span></p>;
  return (
    <Modal drawer title={t(refund ? 'Give back' : 'Payment')} onClose={onClose}>
      <div className="paygrid">
        <aside className="cheque" aria-label={t('Receipt')}>
          <h3>{boot.company}</h3>
          <div><p><b>{shopName}</b></p><p>{dateTime(new Date().toISOString())}</p><p>{t('Cashier')}: {boot.user.name}</p>{cart.customer && <p>{t('Customer')}: {cart.customer.name}</p>}</div>
          <div>{items.map((i, n) => <div key={n}><p><b>{n + 1}. {i.name}</b></p><p><span>{num(i.qty)} × {num(i.price)}</span><span>{num(i.total)} UZS</span></p></div>)}
            {cart.returns?.items.map((i) => <p key={i.item_id}><span>{t('Return')}: {i.name}</span><span>{num(i.qty)}</span></p>)}</div>
          <div>{off > 0 && <>{row(t('Subtotal'), full)}{row(t('Discount'), off)}</>}{row(t(refund ? 'Give back' : 'Total'), total, true)}
            {chosen.map((k) => row(ways.find((w) => w.id === k)?.name, value(k)))}{cashback ? row(t('Cashback'), cashback) : null}{gift?.use ? row(t('Gift card'), gift.use) : null}{change > 0 && row(t('Change'), change)}</div>
          <p className="thanks">{boot.receipt_footer || t('Thank you for your purchase!')}</p>
        </aside>
        <div onKeyDown={(e) => { if (e.key === 'Enter' && ok && (e.target as Element).tagName === 'INPUT') void submit(); }}>
          <div className="paybar">
            <button className="btn" onClick={onClose}><ChevronLeft size={18} aria-hidden />{t('Go back')}</button>
            {onHold && <button className="btn" onClick={onHold}>{t('Hold')}</button>}<button className="btn primary" disabled={!ok || busy} onClick={submit}>{t(refund ? 'Confirm the refund' : 'Pay')}</button>
          </div>
          <div className="sums">
            <div><span>{t('Total')}</span><b>{num(total)} UZS</b></div>
            <div role="status" className={left > 0 || left + change < 0 ? 'owing' : 'settled'}><span>{left + change < 0 ? t('Too much') : change > 0 ? t('Change') : t(refund ? 'Left to give back' : 'To pay')}</span><b>{num(left + change < 0 ? -left - change : change > 0 ? change : Math.max(0, left))} UZS</b></div>
          </div>
          {total > 0 && <>
            <div className="methods">{ways.map((w, n) => <button key={w.id} aria-pressed={w.id in amt} disabled={blocked(w) && !(w.id in amt)} onClick={() => tap(w)}><w.icon size={18} aria-hidden /><span>{w.name}</span>{n < 11 && <kbd>F{n + 1}</kbd>}<Plus size={18} aria-hidden /></button>)}</div>
            {canOwe && !cart.customer && <p className="hint">{t('Add a customer to sell on credit.')}</p>}
            {!chosen.length && <p className="hint">{t('Choose how the customer pays')}</p>}
            <div className="tenders">{chosen.map((k) => { const name = ways.find((w) => w.id === k)?.name; return <div key={k}>
              <header><b>{name}</b><button className="icon" aria-label={`${t('Remove')}: ${name}`} onClick={() => drop(k)}><X size={16} /></button></header>
              <Money autoFocus onFocus={(e: any) => e.target.select()} aria-label={name} value={k === auto ? value(k) : amt[k]} placeholder="0" onChange={(v) => type(k, v)} />
              {k === 'debt' && <Field label={t('Pay back by')}><Text type="date" value={dueDate} min={localDay()} onChange={setDueDate} /></Field>}</div>; })}</div>
          </>}
          {!refund && total > 0 && online && <details><summary>{t('Cashback or gift card')}</summary>
            {cart.customer && <Field label={`${t('Cashback')} (${num(balance)})`}><Money value={cashback} onChange={(v) => setCashback(v === '' ? '' : Math.min(v, balance, total - (gift?.use || 0)))} disabled={!balance} /></Field>}
            <Field label={t('Gift card')}><div className="row"><Text value={code} onChange={(v) => { setCode(v); setGift(null); }} placeholder={t('Card code')} /><button className="btn" disabled={!code.trim() || busy} onClick={() => act(async () => { const g = await get(`/gift-cards/${encodeURIComponent(code.trim())}`); if (g.status !== 'active') throw new ApiError('This gift card is not active', 400); setGift({ ...g, use: Math.min(g.balance, Math.max(0, total - (cashback || 0) - typed)) }); })}>{t('Check')}</button></div></Field>
            {gift && <p>{t('Balance')}: {num(gift.balance)} · {t('Will be used')}: {num(gift.use)}</p>}
          </details>}
          <label className="check"><input type="checkbox" checked={print} onChange={(e) => { setPrint(e.target.checked); localStorage.setItem('print', e.target.checked ? '1' : '0'); }} /><span>{t('Print the receipt')}</span></label>
        </div>
      </div>
    </Modal>
  );
}
