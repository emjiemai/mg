import { useEffect, useMemo, useRef, useState } from 'react';
import { Banknote, CreditCard, HandCoins, History, MessageSquarePlus, Minus, Pause, QrCode, Plus, Search, Trash2, UserRound, X } from 'lucide-react';
import { priceCart, type Manual, type Promo } from '../shared/pricing.ts';
import { t } from './i18n.ts';
import { ApiError, dateTime, del, enqueue, get, load, localDay, num, post, q3, qs, store, uuid, type Any } from './lib.ts';
import { Confirm, Empty, Field, Loading, matches, Modal, Money, Photo, Qty, ScanButton, Scanner, Select, Tabs, Text, useAct, useApp, words } from './ui.tsx';
import { CustomerForm } from './customers.tsx';
import { printReceipt } from './print.tsx';

type Line = { product_id: string; qty: number | ''; seller_id?: string; manual?: Manual | null };
export type Cart = { ref: string; lines: Line[]; customer: Any | null; promo: string; manual: Manual | null; comment: string; held_id?: string | null; returns?: { number: number; items: { item_id: string; qty: number; name: string }[] } | null };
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
  const local = useMemo(() => priceCart(lines.map((l) => { const p = by.get(l.product_id)!; return { product_id: p.id, parent_id: p.parent_id, category_id: p.category_id, qty: Number(l.qty) || 0, price: p.retail, manual: l.manual }; }),
    { promos: cat?.promos ?? [], shopId: shop, now: new Date().toISOString(), code: cart.promo, loyaltyPercent: cart.customer?.loyalty?.kind === 'discount' ? cart.customer.loyalty.percent : 0, cartManual: cart.manual }), [cart, by, cat, shop]);
  const saleBody = () => ({
    client_ref: cart.ref, cashbox_id: till?.id, held_id: cart.held_id, customer_id: cart.customer?.id ?? null, promo_code: cart.promo || null, comment: cart.comment, cart_manual: cart.manual,
    lines: lines.map((l) => ({ product_id: l.product_id, qty: Number(l.qty), seller_id: l.seller_id || boot.user.id, manual: l.manual ?? null })), returns: cart.returns?.items.map(({ item_id, qty }) => ({ item_id, qty })) ?? [],
  });
  const badQty = lines.some((l) => !(Number(l.qty) > 0));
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
  const scan = (code: string) => { const p = cat?.products.find((x) => x.barcode === code.trim() && !x.is_variative && !x.archived); if (p) { add(p); setQ(''); } return !!p; };

  const hits = useMemo(() => {
    const w = words(q);
    return w.length ? (cat?.products ?? []).filter((p) => !p.is_variative && !p.archived && matches(p, w)).slice(0, 8) : [];
  }, [cat, q]);

  if (!cat) return <Loading error={err} retry={refresh} />;
  if (!till) return <Empty>{t('This shop has no till. Add one in Settings.')}</Empty>;
  if (!till.shift_id) return <OpenShift till={till} onDone={async () => { await reload(); }} />;

  const count = q3(lines.reduce((s, l) => s + (Number(l.qty) || 0), 0));
  const canPay = (lines.length > 0 || !!cart.returns) && !badQty && !quoteErr && due !== null && (!online || !!quote);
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
            {cart.returns && <li className="ret"><b>{t('Return from receipt')} #{cart.returns.number}</b>{cart.returns.items.map((r) => <div key={r.item_id}><span>{r.name}</span><span>× {num(r.qty)}</span></div>)}<button className="link" onClick={() => setCart({ ...cart, returns: null })}>{t('Remove the return')}</button></li>}
            {lines.map((l, i) => {
              const p = by.get(l.product_id)!, x = local.lines[i], left = stocked(p);
              return (
                <li key={l.product_id}>
                  <Photo id={p.photo} />
                  <button className="line-name" onClick={() => setLine(i)}><span>{p.name}</span><small>{num(p.retail)}{x.base !== x.total && <em> −{num(x.base - x.total)}</em>}{left !== null && Number(l.qty) > left && !cart.held_id && <strong> {t('In stock')}: {num(left)}</strong>}</small></button>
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
        {can('sales.discount') && <><div className="row"><input ref={rebate} className="grow" inputMode="decimal" aria-label={t('Discount')} placeholder={t('Enter a discount')} value={cart.manual?.value || ''} onChange={(e) => { const v = Number(e.target.value.replace(/\D/g, '')); setCart({ ...cart, manual: v ? { type: rebateType, value: rebateType === 'percent' ? Math.min(100, v) : v } : null }); }} />
          <Tabs value={rebateType} onChange={(type) => setCart({ ...cart, manual: { type: type as Manual['type'], value: 0 } })} items={[['percent', '%'], ['amount', 'UZS']]} /></div>
        <div className="quick">{[15, 30, 50, 75].map((v) => <button key={v} aria-pressed={rebateType === 'percent' && cart.manual?.value === v} onClick={() => setCart({ ...cart, manual: cart.manual?.type === 'percent' && cart.manual.value === v ? null : { type: 'percent', value: v } })}>{v}%</button>)}</div></>}
        <button className="btn note-btn" onClick={() => setDlg('discount')}><MessageSquarePlus size={18} aria-hidden /><span className="cut">{cart.comment || t('Add a note')}</span></button>
        <div className="totals-box">
          <dl><div><dt>{t('Subtotal')}</dt><dd>{num(local.subtotal)} UZS</dd></div><div><dt>{t('Discount')}</dt><dd>{num(local.discount)} UZS</dd></div>
            {!!quote && quote.returned > 0 && <div><dt>{t('Returned goods')}</dt><dd>−{num(quote.returned)}</dd></div>}{!!quote && quote.returned_cashback > 0 && <div><dt>{t('Back to cashback')}</dt><dd>{num(quote.returned_cashback)}</dd></div>}{!!quote && quote.returned_debt > 0 && <div><dt>{t('Taken off the debt')}</dt><dd>{num(quote.returned_debt)}</dd></div>}</dl>
          {quoteErr && <p className="error" role="alert">{t(quoteErr)}</p>}
          <button className="btn primary pay" disabled={!canPay} onClick={() => setDlg('pay')}><span>{t(due !== null && due < 0 ? 'Give back' : 'Pay')} <kbd>L</kbd></span><b>{due === null ? '…' : num(Math.abs(due))} UZS</b></button>
          <button className="btn hold" disabled={!holding || !online} onClick={() => setDlg('hold')}><Pause size={16} aria-hidden />{t('Hold')} <kbd>O</kbd></button>
        </div>
      </aside>

      {dlg === 'scan' && <Scanner onClose={() => setDlg(null)} onCode={(c) => { setDlg(null); if (!scan(c)) toast(`${t('Nothing found')}: ${c}`, true); }} />}
      {dlg === 'clear' && <Confirm text={t('Clear this receipt?')} yes={t('Clear')} onClose={() => setDlg(null)} onYes={() => setCart(newCart())} />}
      {dlg === 'customer' && <PickCustomer onClose={() => setDlg(null)} onPick={(customer) => { setCart({ ...cart, customer }); setDlg(null); }} />}
      {dlg === 'discount' && <Discount cart={cart} onClose={() => setDlg(null)} onSave={(x) => { setCart({ ...cart, ...x }); setDlg(null); }} />}
      {dlg === 'hold' && <Hold cart={cart} shop={shop} onClose={() => setDlg(null)} onDone={() => { setCart(newCart()); setDlg(null); void refresh(); }} />}
      {dlg === 'held' && <Held shop={shop} onClose={() => setDlg(null)} onPick={(h) => { setCart({ ...newCart(), ...h.cart, held_id: h.id, ref: uuid() }); setDlg(null); }} />}
      {line !== null && lines[line] && <LineEdit line={lines[line]} product={by.get(lines[line].product_id)!} onClose={() => setLine(null)} onSave={(x) => { setLineAt(lines[line].product_id, x); setLine(null); }} />}
      {dlg === 'pay' && due !== null && <Pay due={due} cart={cart} quote={quote} onClose={() => setDlg(null)} onHold={lines.length && !cart.returns && online ? () => setDlg('hold') : undefined} onPay={async (pay) => {
        const body = { ...saleBody(), ...pay };
        const finish = () => { setCart(newCart()); setDlg(null); void refresh(); setTimeout(() => box.current?.focus(), 50); };
        try { const r = await post('/sales', body); finish(); return { id: r.id, number: r.number }; }
        catch (e) {
          if (!(e as ApiError).offline || cart.returns || pay.cashback || pay.gift || pay.debt) throw e;
          await enqueue({ sale: { ...body, lines: body.lines.map((l) => ({ ...l, price: by.get(l.product_id)!.retail })), offline: { at: new Date().toISOString() } }, user_id: boot.user.id, total: due });
          const sold = new Map(lines.map((l) => [l.product_id, Number(l.qty)]));
          const next = { ...cat, products: cat.products.map((p) => (sold.has(p.id) && p.type === 'product' ? { ...p, qty: q3(p.qty - sold.get(p.id)!) } : p)) };
          setCat(next); await store(`catalog:${shop}`, next).catch(() => {});
          dispatchEvent(new Event('sale-queued')); setCart(newCart()); setDlg(null);
          return { id: null, number: null };
        }
      }} />}
    </div>
  );
}

function OpenShift({ till, onDone }: { till: Any; onDone: () => Promise<void> }) {
  const { can } = useApp(), { act, busy } = useAct(), [v, setV] = useState<number | ''>('');
  if (!can('shift.manage')) return <Empty>{t('The shift is closed. Ask an employee who can open it.')}</Empty>;
  return <form className="card narrow" onSubmit={(e) => { e.preventDefault(); void act(async () => { await post('/shifts/open', { cashbox_id: till.id, opening: v || 0 }); await onDone(); }, 'The shift is open'); }}><h1>{t('Open a shift')}</h1><p>{till.name}</p><Field label={t('Cash in the drawer now')}><Money autoFocus value={v} onChange={setV} placeholder="0" /></Field><button className="btn primary big" disabled={busy}>{t('Open shift')}</button></form>;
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

function ManualInput({ value, onChange }: { value: Manual | null | undefined; onChange: (m: Manual | null) => void }) {
  const type = value?.type ?? 'percent';
  return <div className="row"><Select aria-label={t('Discount type')} value={type} options={[{ id: 'percent', name: '%' }, { id: 'amount', name: t('Sum') }]} onChange={(v) => onChange({ type: v as any, value: 0 })} />
    {type === 'percent' ? <Qty aria-label={t('Discount')} value={value?.value || ''} onChange={(v) => onChange(v ? { type, value: Math.min(100, v) } : null)} /> : <Money aria-label={t('Discount')} value={value?.value || ''} onChange={(v) => onChange(v ? { type, value: v } : null)} />}</div>;
}
function Discount({ cart, onSave, onClose }: { cart: Cart; onSave: (x: Partial<Cart>) => void; onClose: () => void }) {
  const { can } = useApp(), [m, setM] = useState(cart.manual), [promo, setPromo] = useState(cart.promo), [comment, setComment] = useState(cart.comment);
  return <Modal title={t('Discount')} onClose={onClose} footer={<button className="btn primary" onClick={() => onSave({ manual: m?.value ? m : null, promo: promo.trim(), comment })}>{t('Apply')}</button>}>
    <Field label={t('Promo code')}><Text value={promo} onChange={setPromo} autoCapitalize="characters" /></Field>
    {can('sales.discount') && <Field label={t('Discount on the whole receipt')}><ManualInput value={m} onChange={setM} /></Field>}
    <Field label={t('Comment')}><Text value={comment} onChange={setComment} /></Field>
  </Modal>;
}
function LineEdit({ line, product, onSave, onClose }: { line: Line; product: Any; onSave: (x: Partial<Line>) => void; onClose: () => void }) {
  const { boot, can } = useApp(), [m, setM] = useState(line.manual), [seller, setSeller] = useState(line.seller_id ?? boot.user.id);
  return <Modal title={product.name} onClose={onClose} footer={<button className="btn primary" onClick={() => onSave({ manual: m?.value ? m : null, seller_id: seller })}>{t('Apply')}</button>}>
    <Field label={t('Seller')}><Select value={seller} onChange={setSeller} options={boot.users} /></Field>
    {can('sales.discount') && <Field label={t('Discount on this item')}><ManualInput value={m} onChange={setM} /></Field>}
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

const payIcon = (p: Any) => (p.is_cash ? Banknote : /click|payme|uzum|apelsin|qr/i.test(p.name) ? QrCode : CreditCard);
/** One tap pays everything with one method. "Mixed payment" opens a sum for each method. */
function Pay({ due, cart, quote, onPay, onHold, onClose }: { due: number; cart: Cart; quote: Any | null; onPay: (p: Any) => Promise<{ id: string | null; number: number | null }>; onHold?: () => void; onClose: () => void }) {
  const { boot, can, toast, online } = useApp(), types = boot.payment_types.filter((p: Any) => p.active), refund = due < 0, total = Math.abs(due);
  const [mixed, setMixed] = useState(false), [one, setOne] = useState(''), [got, setGot] = useState<number | ''>(''), [amt, setAmt] = useState<Record<string, number | ''>>({}), [cashback, setCashback] = useState<number | ''>(''), [gift, setGift] = useState<Any | null>(null), [code, setCode] = useState(''), [debt, setDebt] = useState<number | ''>(''), [dueDate, setDueDate] = useState(''), [print, setPrint] = useState(localStorage.getItem('print') !== '0');
  const { act, busy } = useAct();
  const cashId = types.find((p: Any) => p.is_cash)?.id, bonus = (cashback || 0) + (gift?.use || 0), rest = Math.max(0, total - bonus);
  const paid: Record<string, number> = mixed ? Object.fromEntries(types.map((p: Any) => [p.id, amt[p.id] || 0])) : one && one !== 'debt' ? { [one]: one === cashId && got !== '' && !refund ? got : rest } : {};
  const credit = mixed ? debt || 0 : one === 'debt' ? rest : 0, entered = Object.values(paid).reduce((s, v) => s + v, 0);
  const left = total - entered - bonus - credit;
  // Only cash can be more than the total: the rest is change.
  const change = left < 0 && !refund ? Math.min(-left, paid[cashId] || 0) : 0, ok = left + change === 0;
  const canOwe = !refund && online && can('sales.debt'), balance = quote?.cashback_balance ?? 0;
  const fill = (id: string) => setAmt({ ...amt, [id]: (amt[id] || 0) + Math.max(0, left) });
  const submit = () => act(async () => {
    const payments = Object.entries(paid).map(([id, v]) => ({ payment_type_id: id, amount: (v - (id === cashId ? change : 0)) * (refund ? -1 : 1) })).filter((p) => p.amount);
    const r = await onPay({ payments, cashback: cashback || 0, gift: gift?.use ? { code: gift.code, amount: gift.use } : null, debt: credit ? { amount: credit, due_date: dueDate || null } : null });
    toast(r.number ? `${t('Receipt')} #${r.number}${change ? ` · ${t('Change')}: ${num(change)}` : ''}` : `${t('Sale saved on this device')}${change ? ` · ${t('Change')}: ${num(change)}` : ''}`);
    if (print && r.id) void get(`/sales/${r.id}`).then((o) => printReceipt(o, boot)).catch(() => toast(t('The receipt could not be printed'), true));
  });
  const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter' && ok) void submit(); };
  const until = <Field label={t('Pay back by')}><Text type="date" value={dueDate} min={localDay()} onChange={setDueDate} /></Field>;
  return (
    <Modal title={t(refund ? 'Give back' : 'Payment')} onClose={onClose} footer={<>
      <p className={`pay-left ${left > 0 || left + change < 0 ? 'error' : 'change'}`} role="status">{left > 0 ? `${t(refund ? 'Left to give back' : 'Left to pay')}: ${num(left)}` : left + change < 0 ? `${t('Too much')}: ${num(-left - change)}` : change > 0 ? `${t('Change')}: ${num(change)}` : ''}</p>
      {onHold && <button className="btn big" onClick={onHold}>{t('Hold')}</button>}<button className="btn primary big" disabled={!ok || busy} onClick={submit}>{t(refund ? 'Confirm the refund' : 'Pay')}</button></>}>
      <div className="due"><b>{num(total)}</b> <span>UZS</span></div>
      {total > 0 && <>
        <label className="switch"><span>{t('Mixed payment')}</span><input type="checkbox" role="switch" checked={mixed} onChange={(e) => { setMixed(e.target.checked); setOne(''); setGot(''); setAmt({}); setDebt(''); }} /></label>
        {!mixed ? <>
          <div className="ways">{types.map((p: Any) => { const I = payIcon(p); return <button key={p.id} aria-pressed={one === p.id} onClick={() => { setOne(p.id); setGot(''); }}><I size={22} aria-hidden />{t(p.name)}</button>; })}{canOwe && <button aria-pressed={one === 'debt'} disabled={!cart.customer} onClick={() => setOne('debt')}><HandCoins size={22} aria-hidden />{t('On credit')}</button>}</div>
          {canOwe && !cart.customer && <p className="hint">{t('Add a customer to sell on credit.')}</p>}
          {one === cashId && !refund && <Field label={t('Cash received')}><Money autoFocus value={got} placeholder={num(rest)} onChange={setGot} onKeyDown={enter} /></Field>}
          {one === 'debt' && until}
        </> : <div className="pays">{types.map((p: Any) => <div key={p.id}><button className="btn" onClick={() => fill(p.id)} disabled={left <= 0}>{t(p.name)}</button><Money aria-label={t(p.name)} value={amt[p.id] ?? ''} placeholder="0" onChange={(v) => setAmt({ ...amt, [p.id]: v })} onKeyDown={enter} /></div>)}
          {canOwe && cart.customer && <div><button className="btn" onClick={() => setDebt((debt || 0) + Math.max(0, left))} disabled={left <= 0}>{t('On credit')}</button><Money aria-label={t('On credit')} value={debt} placeholder="0" onChange={setDebt} /></div>}{credit > 0 && until}</div>}
      </>}
      {!refund && total > 0 && online && <details><summary>{t('Cashback or gift card')}</summary>
        {cart.customer && <Field label={`${t('Cashback')} (${num(balance)})`}><Money value={cashback} onChange={(v) => setCashback(v === '' ? '' : Math.min(v, balance, total - (gift?.use || 0)))} disabled={!balance} /></Field>}
        <Field label={t('Gift card')}><div className="row"><Text value={code} onChange={(v) => { setCode(v); setGift(null); }} placeholder={t('Card code')} /><button className="btn" disabled={!code.trim() || busy} onClick={() => act(async () => { const g = await get(`/gift-cards/${encodeURIComponent(code.trim())}`); if (g.status !== 'active') throw new ApiError('This gift card is not active', 400); setGift({ ...g, use: Math.min(g.balance, Math.max(0, total - (cashback || 0) - (mixed ? entered + credit : 0))) }); })}>{t('Check')}</button></div></Field>
        {gift && <p>{t('Balance')}: {num(gift.balance)} · {t('Will be used')}: {num(gift.use)}</p>}
      </details>}
      <label className="check"><input type="checkbox" checked={print} onChange={(e) => { setPrint(e.target.checked); localStorage.setItem('print', e.target.checked ? '1' : '0'); }} /><span>{t('Print the receipt')}</span></label>
    </Modal>
  );
}
