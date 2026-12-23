import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from '../server/db.ts';
import * as c from '../server/core.ts';
import { priceCart, type Promo } from '../shared/pricing.ts';

let ref = 0;
function shop() {
  const db = new Db(':memory:');
  const uid = c.setup(db, { company: 'T', shop: 'A', name: 'Owner', login: 'o', password: 'test-password' });
  const u: c.User = { id: uid, name: 'Owner', login: 'o', permissions: [], shop_ids: [], is_owner: true };
  const s = db.get('SELECT id FROM shops')!.id as string, box = db.get('SELECT id FROM cashboxes')!.id as string, cash = c.cashType(db);
  c.startShift(db, u, { cashbox_id: box, opening: 100 });
  const add = (name: string, retail: number, supply: number, qty: number) => {
    const p = c.saveProduct(db, u, { name, retail, supply });
    if (qty) c.advanceDocument(db, u, c.saveDocument(db, u, { type: 'import', shop_id: s, items: [{ product_id: p, qty, supply, retail }] }), 'finish');
    return p;
  };
  const sell = (o: Partial<c.SaleIn>, amount?: number) => {
    const d = { client_ref: `r${++ref}`, cashbox_id: box, lines: [], payments: [], ...o } as c.SaleIn;
    if (amount !== undefined) d.payments = [{ payment_type_id: cash, amount }];
    return c.createSale(db, u, d);
  };
  const st = (p: string, sh = s) => c.stockQty(db, p, sh);
  const items = (o: string) => db.all('SELECT * FROM order_items WHERE order_id=?', o);
  const drawer = () => c.shiftCash(db, c.openShift(db, box)!);
  return { db, u, s, box, cash, add, sell, st, items, drawer };
}
const promo = (p: Partial<Promo>): Promo => ({ id: 'p', name: 'p', kind: 'PERCENT', code: null, starts_at: null, ends_at: null, active: 1, shop_ids: [], product_ids: [], category_ids: [], config: {}, ...p });
const price = (lines: any[], o: any = {}) => priceCart(lines, { promos: [], shopId: 's', now: '2026-01-01', ...o });

test('promotions: all seven kinds', () => {
  const l = [{ product_id: 'a', qty: 2, price: 100 }, { product_id: 'b', qty: 1, price: 60 }];
  const t = (p: Partial<Promo>) => price(l, { promos: [promo(p)] }).total;
  assert.equal(t({ config: { percent: 10 } }), 234);
  assert.equal(t({ kind: 'FIXED_PRICE', product_ids: ['a'], config: { price: 70 } }), 200);
  assert.equal(t({ kind: 'N_PLUS_M', config: { buy: 2, free: 1 } }), 200);
  assert.equal(t({ kind: 'N_PLUS_M', config: { buy: 3, free: 1 } }), 260);
  const tiers = [{ from: 1, percent: 20 }, { from: 2, percent: 30 }, { from: 3, percent: 40 }];
  assert.equal(t({ kind: 'CAROUSEL', config: { tiers } }), 156);
  assert.equal(t({ kind: 'ITEM_COUNT_PRODUCT', config: { tiers } }), 188);
  assert.equal(t({ kind: 'ITEM_COUNT_CART', product_ids: ['b'], config: { tiers } }), 236);
  assert.equal(t({ kind: 'RECEIPT_SUM', config: { tiers: [{ from: 260, percent: 50 }] } }), 130);
  assert.equal(t({ kind: 'RECEIPT_SUM', config: { tiers: [{ from: 261, percent: 50 }] } }), 260);
});

test('promo code, dates and loyalty never stack', () => {
  const l = [{ product_id: 'a', qty: 1, price: 1000 }];
  const p = promo({ code: 'NEW', config: { percent: 20 }, ends_at: '2026-02-01' });
  assert.equal(price(l, { promos: [p] }).total, 1000);
  assert.equal(price(l, { promos: [p], code: 'new', loyaltyPercent: 5 }).total, 800);
  assert.equal(price(l, { promos: [p], code: 'new', now: '2026-03-01', loyaltyPercent: 5 }).total, 950);
});

test('receipt discount is spread exactly', () => {
  const r = price([{ product_id: 'a', qty: 1, price: 333 }, { product_id: 'b', qty: 1, price: 333 }, { product_id: 'c', qty: 1, price: 334 }], { cartManual: { type: 'amount', value: 100 } });
  assert.equal(r.total, 900);
  assert.equal(r.lines.reduce((s, l) => s + l.total, 0), 900);
});

test('sale moves stock and cash; repeat submit does nothing; bad payment changes nothing', () => {
  const t = shop(); const p = t.add('Shirt', 1000, 600, 5);
  assert.throws(() => t.sell({ lines: [{ product_id: p, qty: 2 }] }, 1999), /does not match/);
  assert.equal(t.st(p), 5);
  const a = t.sell({ client_ref: 'same', lines: [{ product_id: p, qty: 2 }] }, 2000);
  assert.equal(t.sell({ client_ref: 'same', lines: [{ product_id: p, qty: 2 }] }, 2000).id, a.id);
  assert.equal(t.st(p), 3);
  assert.equal(t.drawer(), 2100);
  assert.throws(() => t.sell({ lines: [{ product_id: p, qty: 4 }] }, 4000), /Not enough stock/);
  assert.throws(() => t.sell({ lines: [{ product_id: p, qty: 2 }, { product_id: p, qty: 2 }] }, 4000), /Not enough stock/);
  assert.equal(t.st(p), 3);
});

test('returning in pieces gives back exactly what was paid', () => {
  const t = shop(); const p = t.add('Sock', 333, 100, 3);
  const o = t.sell({ lines: [{ product_id: p, qty: 3, manual: { type: 'amount', value: 100 } }] }, 899);
  const it = t.items(o.id)[0].id; let back = 0;
  for (let i = 0; i < 3; i++) {
    const returns = [{ item_id: it, qty: 1 }];
    const due = c.quoteSale(t.db, t.u, { client_ref: 'q', cashbox_id: t.box, lines: [], payments: [], returns }).due;
    back += due; t.sell({ comment: 'Too small', returns }, due);
  }
  assert.equal(back, -899); assert.equal(t.st(p), 3);
  assert.throws(() => t.sell({ comment: 'Too small', returns: [{ item_id: it, qty: 1 }] }, -299), /more than was sold/);
});

test('exchange, and returning an item that came from an exchange', () => {
  const t = shop(); const a = t.add('A', 1000, 500, 1), b = t.add('B', 1500, 700, 1);
  const o = t.sell({ lines: [{ product_id: a, qty: 1 }] }, 1000);
  const x = t.sell({ lines: [{ product_id: b, qty: 1 }], comment: 'Too small', returns: [{ item_id: t.items(o.id)[0].id, qty: 1 }] }, 500);
  assert.equal(t.db.get('SELECT type FROM orders WHERE id=?', x.id)!.type, 'EXCHANGE');
  t.sell({ comment: 'Too small', returns: [{ item_id: t.items(x.id).find((i) => i.kind === 'sale')!.id, qty: 1 }] }, -1500);
  assert.equal(t.drawer(), 100);
  assert.deepEqual([t.st(a), t.st(b)], [1, 1]);
});

test('cashback is earned, spent and reversed', () => {
  const t = shop(); const p = t.add('P', 10000, 1, 9);
  const cu = c.saveCustomer(t.db, t.u, { name: 'C', phone: '+998 90 111' });
  const bal = () => t.db.get('SELECT cashback b FROM customers WHERE id=?', cu)!.b;
  t.sell({ customer_id: cu, lines: [{ product_id: p, qty: 1 }] }, 10000); assert.equal(bal(), 100);
  const o = t.sell({ customer_id: cu, cashback: 100, lines: [{ product_id: p, qty: 1 }] }, 9900); assert.equal(bal(), 99);
  t.sell({ comment: 'Too small', returns: [{ item_id: t.items(o.id)[0].id, qty: 1 }] }, -9900); assert.equal(bal(), 100);
  assert.throws(() => t.sell({ customer_id: cu, cashback: 101, lines: [{ product_id: p, qty: 1 }] }, 9899), /cashback/);
});

test('debt: credit sale, repayment, and a return clears the debt first', () => {
  const t = shop(); const p = t.add('P', 1000, 1, 5); const cu = c.saveCustomer(t.db, t.u, { name: 'C' });
  assert.throws(() => t.sell({ lines: [{ product_id: p, qty: 1 }], debt: { amount: 1000 } }), /customer/);
  const o = t.sell({ customer_id: cu, lines: [{ product_id: p, qty: 2 }], debt: { amount: 1500 } }, 500);
  const d = t.db.get('SELECT * FROM debts')!;
  const pay = (amount: number) => c.repayDebt(t.db, t.u, { debt_id: d.id, cashbox_id: t.box, payment_type_id: t.cash, amount });
  pay(700); assert.throws(() => pay(801), /800/);
  t.sell({ comment: 'Too small', returns: [{ item_id: t.items(o.id)[0].id, qty: 1 }] }, -200);
  assert.equal(c.debtLeft(t.db.get('SELECT * FROM debts')!), 0);
});

test('gift card is not revenue until spent, and cannot be overspent', () => {
  const t = shop(); const p = t.add('P', 1000, 1, 5);
  t.db.insert('gift_cards', { id: 'g', code: 'G1', amount: 1500, balance: 1500, created_at: 'x' });
  const use = (amount: number, cash?: number) => t.sell({ lines: [{ product_id: p, qty: 1 }], gift: { code: 'g1', amount } }, cash);
  assert.throws(() => use(1000), /not active/);
  c.sellGiftCard(t.db, t.u, { code: 'G1', cashbox_id: t.box, payment_type_id: t.cash });
  assert.equal(t.db.all('SELECT * FROM orders').length, 0);
  use(1000); assert.throws(() => use(600, 400), /only 500/); use(500, 500);
  assert.equal(t.db.get('SELECT status s FROM gift_cards')!.s, 'used');
});

test('transfer: goods leave on send, shortages come back, cancel restores', () => {
  const t = shop(); const p = t.add('P', 10, 5, 10); const b = c.createShop(t.db, { name: 'B' });
  const mk = () => c.saveDocument(t.db, t.u, { type: 'transfer', shop_id: t.s, to_shop_id: b, items: [{ product_id: p, qty: 4 }] });
  const d = mk(); assert.throws(() => c.advanceDocument(t.db, t.u, d, 'finish'), /Send/);
  c.advanceDocument(t.db, t.u, d, 'send'); assert.deepEqual([t.st(p), t.st(p, b)], [6, 0]);
  c.advanceDocument(t.db, t.u, d, 'finish', { [p]: 3 }); assert.deepEqual([t.st(p), t.st(p, b)], [7, 3]);
  assert.throws(() => c.advanceDocument(t.db, t.u, d, 'finish'), /Send/);
  const e = mk(); c.advanceDocument(t.db, t.u, e, 'send'); c.advanceDocument(t.db, t.u, e, 'cancel'); assert.equal(t.st(p), 7);
});

test('stocktaking keeps sales made during the count; full count zeroes the rest', () => {
  const t = shop(); const a = t.add('A', 10, 5, 10), b = t.add('B', 10, 5, 4);
  const count = { full_count: 1, items: [{ product_id: a, fact_qty: 9 }] };
  const d = c.saveDocument(t.db, t.u, { type: 'stocktaking', shop_id: t.s, ...count });
  t.sell({ lines: [{ product_id: a, qty: 2 }] }, 20);
  c.saveDocument(t.db, t.u, { id: d, ...count });
  c.advanceDocument(t.db, t.u, d, 'finish');
  assert.deepEqual([t.st(a), t.st(b)], [7, 0]);
});

test('order, supplier balance, average cost, write-off, repricing', () => {
  const t = shop(); const p = t.add('P', 100, 50, 10); const s = c.byName(t.db, 'suppliers', 'S')!;
  const d = c.saveDocument(t.db, t.u, { type: 'order', shop_id: t.s, supplier_id: s, items: [{ product_id: p, qty: 12, supply: 80 }] });
  c.advanceDocument(t.db, t.u, d, 'send'); assert.equal(t.st(p), 10);
  c.advanceDocument(t.db, t.u, d, 'finish', { [p]: 10 });
  assert.equal(t.db.get('SELECT supply s FROM prices')!.s, 65);
  c.moneyOperation(t.db, t.u, { kind: 'supplier_pay', cashbox_id: t.box, payment_type_id: t.cash, supplier_id: s, amount: 300 });
  assert.deepEqual(c.supplierBalance(t.db, s), { received: 800, paid: 300, owed: 500 });
  const run = (type: string, item: any) => c.advanceDocument(t.db, t.u, c.saveDocument(t.db, t.u, { type, reason: 'x', shop_id: t.s, items: [{ product_id: p, ...item }] }), 'finish');
  run('writeoff', { qty: 5 }); assert.equal(t.st(p), 15);
  assert.throws(() => run('writeoff', { qty: 16 }), /Not enough/);
  run('repricing', { retail: 140 }); assert.equal(t.db.get('SELECT retail r FROM prices')!.r, 140);
});

test('held receipt reserves stock for its owner', () => {
  const t = shop(); const p = t.add('P', 10, 5, 3);
  const h = c.holdCart(t.db, t.u, { shop_id: t.s, cart: { lines: [{ product_id: p, qty: 2 }] } });
  assert.throws(() => t.sell({ lines: [{ product_id: p, qty: 2 }] }, 20), /available 1/);
  t.sell({ held_id: h, lines: [{ product_id: p, qty: 2 }] }, 20); assert.equal(t.st(p), 1);
});

test('bundle sells its parts; variations; offline sale keeps the money taken', () => {
  const t = shop(); const p = t.add('P', 1000, 400, 5);
  const b = c.saveProduct(t.db, t.u, { name: 'Set', type: 'bundle', retail: 1800, parts: [{ product_id: p, qty: 2 }] });
  const o = t.sell({ lines: [{ product_id: b, qty: 1 }] }, 1800);
  assert.equal(t.st(p), 3); assert.equal(t.items(o.id)[0].supply_sum, 800);
  c.saveProduct(t.db, t.u, { name: 'Tee', is_variative: 1, retail: 50, variations: [{ attributes: { Size: 'M' } }, { attributes: { Size: 'L' } }] });
  assert.equal(t.db.get("SELECT COUNT(*) n FROM products WHERE name IN('Tee / M','Tee / L') AND barcode<>''")!.n, 2);
  const off = t.sell({ lines: [{ product_id: p, qty: 4, price: 900 }], offline: { at: new Date().toISOString() } }, 3500);
  assert.equal(t.db.get('SELECT total FROM orders WHERE id=?', off.id)!.total, 3500);
  assert.equal(t.items(off.id)[0].total, 3500); assert.equal(t.st(p), -1);
});

test('file import is all or nothing', () => {
  const t = shop();
  assert.throws(() => c.importProducts(t.db, t.u, [{ name: 'A', retail: '10', qty: '2' }, { name: '', retail: '5' }], t.s), /Row 3/);
  assert.equal(t.db.get('SELECT COUNT(*) n FROM products')!.n, 0);
  assert.deepEqual(c.importProducts(t.db, t.u, [{ name: 'A', retail: '10', qty: '2', category: 'Shoes' }], t.s), { created: 1, existing: 0, stocked: 1, repriced: 0 });
});

test('permissions and shop access are enforced; shift close reports the difference', () => {
  const t = shop(); const p = t.add('P', 100, 5, 5);
  const cashier: c.User = { ...t.u, is_owner: false, permissions: ['sales.sell', 'shift.manage'], shop_ids: ['other'] };
  const d = { client_ref: 'z', cashbox_id: t.box, lines: [{ product_id: p, qty: 1, manual: { type: 'percent', value: 50 } }], payments: [{ payment_type_id: t.cash, amount: 50 }] } as c.SaleIn;
  assert.throws(() => c.createSale(t.db, cashier, d), /no access/);
  assert.throws(() => c.createSale(t.db, { ...cashier, shop_ids: [] }, d), /permission/);
  assert.equal(c.endShift(t.db, t.u, { cashbox_id: t.box, counted: 90 }).difference, -10);
  t.sell({ lines: [{ product_id: p, qty: 1 }] }, 100); // no shift has to be opened by hand
  assert.ok(c.openShift(t.db, t.box));
});

test('one payment settles several debts, the earliest due date first', () => {
  const x = shop(), p = x.add('Coat', 1000, 400, 10), who = c.saveCustomer(x.db, x.u, { name: 'Ann' });
  const owe = (due_date: string | null) => x.sell({ customer_id: who, lines: [{ product_id: p, qty: 1 }], debt: { amount: 1000, due_date } });
  owe(null); owe('2030-02-01'); owe('2030-01-01');
  const pay = (amount: number) => c.repayAll(x.db, x.u, { customer_id: who, cashbox_id: x.box, payment_type_id: x.cash, amount });
  assert.throws(() => pay(3001), /Only 3000/);
  pay(1500);
  assert.deepEqual(x.db.all('SELECT due_date, paid FROM debts ORDER BY due_date IS NULL, due_date').map((d) => [d.due_date, d.paid]), [['2030-01-01', 1000], ['2030-02-01', 500], [null, 0]]);
  assert.equal(x.drawer(), 1600);
});
test('product photos: only photos, main one first, shown on every size', () => {
  const x = shop(), jpg = (n: number) => Buffer.from([0xff, 0xd8, 0xff, n]).toString('base64');
  const p = c.saveProduct(x.db, x.u, { name: 'Shirt', retail: 10 });
  assert.throws(() => c.addPhoto(x.db, x.u, p, { full: Buffer.from('<svg>').toString('base64'), thumb: jpg(1) }), /not a photo/);
  const one = c.addPhoto(x.db, x.u, p, { full: jpg(1), thumb: jpg(1) }), two = c.addPhoto(x.db, x.u, p, { full: jpg(2), thumb: jpg(2) });
  c.mainPhoto(x.db, x.u, two);
  assert.deepEqual(x.db.all('SELECT id FROM photos ORDER BY sort').map((r) => r.id), [two, one]);
  const cashier: c.User = { ...x.u, is_owner: false, permissions: ['products.view'] };
  assert.throws(() => c.addPhoto(x.db, cashier, p, { full: jpg(3), thumb: jpg(3) }), /permission/);
});

test('file import keeps description and extra fields; no supply price keeps the cost', () => {
  const t = shop();
  const row = { name: 'Cup', barcode: '123', retail: '10', qty: '2', supply: '4', description: 'White', traits: { 'ИКПУ': '0690' } };
  c.importProducts(t.db, t.u, [row], t.s);
  c.importProducts(t.db, t.u, [{ ...row, supply: '' }], t.s);
  const p = t.db.get('SELECT * FROM products WHERE barcode=?', '123')!, field = t.db.get('SELECT * FROM characteristics')!;
  assert.equal(p.description, 'White');
  assert.equal(field.name, 'ИКПУ');
  assert.deepEqual(JSON.parse(p.traits), { [field.id]: '0690' });
  assert.equal(t.db.get('SELECT supply FROM prices WHERE product_id=? AND shop_id=?', p.id, t.s)!.supply, 4);
});

test('customer documents: only photos and PDFs, at most five, with the right', () => {
  const t = shop();
  const who = c.saveCustomer(t.db, t.u, { name: 'A' }), pdf = { name: 'passport.pdf', data: Buffer.from('%PDF-1.4').toString('base64') };
  const first = c.addCustomerFile(t.db, t.u, who, pdf);
  assert.equal(t.db.get('SELECT type FROM customer_files WHERE id=?', first)!.type, 'application/pdf');
  assert.throws(() => c.addCustomerFile(t.db, t.u, who, { name: 'x.pdf', data: Buffer.from('<html>').toString('base64') }), /photo or a PDF/);
  assert.throws(() => c.addCustomerFile(t.db, { ...t.u, is_owner: false, permissions: ['customers.view'] }, who, pdf), /permission/);
  for (let i = 0; i < 4; i++) c.addCustomerFile(t.db, t.u, who, pdf);
  assert.throws(() => c.addCustomerFile(t.db, t.u, who, pdf), /up to 5/);
  c.removeCustomerFile(t.db, t.u, first);
  assert.equal(t.db.get('SELECT COUNT(*) n FROM customer_files')!.n, 4);
});

test('a sale gets no discount that nobody typed', () => {
  const t = shop(); const p = t.add('P', 1000, 500, 5);
  t.db.insert('promos', { id: 'auto', name: 'auto', kind: 'PERCENT', config: '{"percent":10}', created_at: '2026-01-01' });
  t.db.run(`UPDATE loyalty SET kind='discount', tiers='[{"from":0,"percent":5}]'`);
  const customer_id = c.saveCustomer(t.db, t.u, { name: 'A' });
  c.createSale(t.db, t.u, { client_ref: 'n', cashbox_id: t.box, customer_id, lines: [{ product_id: p, qty: 1 }], payments: [{ payment_type_id: t.cash, amount: 1000 }] } as c.SaleIn);
  assert.equal(t.db.get('SELECT total FROM orders')!.total, 1000);
});

test('a product keeps its "with series" mark', () => {
  const t = shop(), mark = (id: string) => t.db.get('SELECT series FROM products WHERE id=?', id)!.series;
  const p = c.saveProduct(t.db, t.u, { name: 'S', retail: 10, series: 1 });
  c.saveProduct(t.db, t.u, { id: p, name: 'S renamed', retail: 10 });
  assert.equal(mark(p), 1);
});

test('a file loaded twice finds its products by SKU, or by name without one', () => {
  const t = shop(), rows = [{ name: 'Часы', sku: 'W-1', retail: '500', qty: '3' }, { name: 'Ремень', retail: '50', qty: '1' }];
  assert.equal(c.importProducts(t.db, t.u, rows, t.s, { skus: true }).created, 2);
  assert.equal(c.importProducts(t.db, t.u, [{ ...rows[0]!, name: 'ЧАСЫ', sku: 'w-1' }, rows[1]!], t.s, { skus: true }).existing, 2);
  assert.equal(t.db.get('SELECT SUM(qty) q FROM stock')!.q, 8);
  // Sizes under one SKU are matched by name, and a new size is a new product.
  const size = (n: string) => ({ name: `Shirt ${n}`, sku: 'SH', retail: '10' });
  assert.equal(c.importProducts(t.db, t.u, [size('S'), size('M')], t.s).created, 2);
  assert.deepEqual(c.importProducts(t.db, t.u, [size('S'), size('M'), size('L')], t.s), { created: 1, existing: 2, stocked: 0, repriced: 0 });
  assert.throws(() => c.importProducts(t.db, t.u, [rows[0]!, rows[0]!], t.s), /Row 3: Часы appears twice/);
  c.saveProduct(t.db, t.u, { name: 'Часы', sku: 'W-1', retail: 1 });
  assert.throws(() => c.importProducts(t.db, t.u, [rows[0]!], t.s), /add a barcode/);
});

test('a row without a quantity still changes the price, but not from an order', () => {
  const t = shop(), p = t.add('P', 500, 200, 3), code = t.db.get('SELECT barcode b FROM products WHERE id=?', p)!.b, row = { name: 'P', barcode: code, retail: '900' };
  const price = () => ({ ...t.db.get('SELECT retail, supply FROM prices WHERE product_id=? AND shop_id=?', p, t.s) });
  assert.equal(c.importProducts(t.db, t.u, [row, { name: 'New', retail: '5', qty: '1' }], t.s, { order: { supplier_id: c.byName(t.db, 'suppliers', 'S')! } }).repriced, 0);
  assert.equal(price().retail, 500);
  assert.equal(c.importProducts(t.db, t.u, [row], t.s).repriced, 1);
  assert.deepEqual(price(), { retail: 900, supply: 200 });
});

test('names in Russian are the same in any letter case', () => {
  const t = shop(), a = c.byName(t.db, 'suppliers', 'Ромашка');
  assert.equal(c.byName(t.db, 'suppliers', 'РОМАШКА'), a);
  const cat = c.byName(t.db, 'categories', 'стиральная машина')!;
  assert.equal(t.db.get('SELECT name FROM categories WHERE id=?', cat)!.name, 'Стиральная машина');
  t.db.update('categories', cat, { deleted: 1 });
  c.byName(t.db, 'categories', 'СТИРАЛЬНАЯ МАШИНА');
  assert.equal(t.db.get('SELECT deleted FROM categories WHERE id=?', cat)!.deleted, 0);
});

test('a new product sent twice with the same reference is created once', () => {
  const x = shop(), ref = crypto.randomUUID(), send = { name: 'Twice', retail: 10, ref };
  const a = c.saveProduct(x.db, x.u, send), b = c.saveProduct(x.db, x.u, send);
  assert.equal(a, b);
  assert.equal(x.db.all("SELECT id FROM products WHERE name='Twice'").length, 1);
  assert.throws(() => c.saveProduct(x.db, x.u, { name: 'Bad', ref: 'x' }));
});

/* ── Serial and batch numbers ── */
const one = (...codes: string[]) => codes.map((code) => ({ code, qty: 1 }));
function numbered(series: number) {
  const t = shop(), p = c.saveProduct(t.db, t.u, { name: 'N', retail: 100, supply: 50, series }), codes = (s = t.s) => c.stockLots(t.db, p, s).map((l) => `${l.code}:${l.qty}`).join(' ');
  const doc = (type: string, item: any, o: any = {}) => c.saveDocument(t.db, t.u, { type, shop_id: t.s, items: [{ product_id: p, ...item }], ...o });
  const run = (type: string, item: any, o: any = {}) => { const d = doc(type, item, o); c.advanceDocument(t.db, t.u, d, 'finish'); return d; };
  const sale = (qty: number, lots?: c.Lot[], o: any = {}) => t.sell({ lines: [{ product_id: p, qty, lots }], ...o }, 100 * qty);
  return { ...t, p, codes, doc, run, sale };
}
test('serial numbers follow each unit through receipt, sale and return', () => {
  const t = numbered(1);
  assert.throws(() => t.run('import', { qty: 2 }), /Enter the numbers: N/);
  assert.throws(() => t.run('import', { qty: 2, lots: one('A') }), /Enter the numbers/);
  assert.throws(() => t.run('import', { qty: 2, lots: one('A', 'A') }), /A is listed twice/);
  t.run('import', { qty: 3, lots: one('A', 'B', 'C') });
  assert.throws(() => t.run('import', { qty: 1, lots: one('B') }), /Serial number B is already in stock/);
  assert.throws(() => t.sale(1), /Enter the numbers/);
  assert.throws(() => t.sale(1, one('Z')), /Number Z is not in stock/);
  assert.throws(() => t.sale(1, one('A', 'B')), /Too many numbers/);
  assert.equal(t.codes(), 'A:1 B:1 C:1'); assert.equal(t.st(t.p), 3);
  const o = t.sale(2, one('A', 'C')); assert.equal(t.codes(), 'B:1');
  const item_id = t.items(o.id)[0]!.id, back = (qty: number, lots?: c.Lot[]) => t.sell({ comment: 'x', returns: [{ item_id, qty, lots }] }, -100 * qty);
  assert.throws(() => back(1), /Enter the numbers/);
  assert.throws(() => back(1, one('B')), /Number B was not among these goods/);
  back(1, one('C')); assert.equal(t.codes(), 'B:1 C:1');
  back(1); assert.equal(t.codes(), 'B:1 C:1 A:1');
});
test('a cancelled sale puts its numbers back, and an offline sale is never refused', () => {
  const t = numbered(1); t.run('import', { qty: 2, lots: one('A', 'B') });
  c.voidSale(t.db, t.u, t.sale(2, one('A', 'B')).id, { reason: 'x' }); assert.equal(t.codes(), 'A:1 B:1');
  t.sale(1, one('Q'), { offline: { at: new Date().toISOString() } }); assert.equal(t.st(t.p), 1); assert.equal(t.codes(), 'A:1 B:1');
  // The count then has to say which one is really there.
  assert.throws(() => t.run('stocktaking', { fact_qty: 1 }), /Enter the numbers/);
  t.run('stocktaking', { fact_qty: 1, fact_lots: one('B') }); assert.equal(t.codes(), 'B:1');
});
test('batches are split, transferred in part and written off', () => {
  const t = numbered(2), to = c.createShop(t.db, { name: 'B' });
  t.run('import', { qty: 10, lots: [{ code: 'L1', qty: 6 }, { code: 'L2', qty: 4 }] });
  t.sale(3, [{ code: 'L1', qty: 1 }, { code: 'L2', qty: 2 }]); assert.equal(t.codes(), 'L1:5 L2:2');
  const d = t.doc('transfer', { qty: 4, lots: [{ code: 'L1', qty: 2 }, { code: 'L2', qty: 2 }] }, { to_shop_id: to });
  c.advanceDocument(t.db, t.u, d, 'send'); assert.equal(t.codes(), 'L1:3');
  assert.throws(() => c.advanceDocument(t.db, t.u, d, 'finish', { [t.p]: 3 }), /Enter the numbers/);
  c.advanceDocument(t.db, t.u, d, 'finish', { [t.p]: 3 }, { [t.p]: [{ code: 'L1', qty: 2 }, { code: 'L2', qty: 1 }] });
  assert.equal(t.codes(to), 'L1:2 L2:1'); assert.equal(t.codes(), 'L1:3 L2:1');
  t.run('writeoff', { qty: 1, lots: one('L2') }, { reason: 'x' }); assert.equal(t.codes(), 'L1:3');
  assert.throws(() => c.saveProduct(t.db, t.u, { id: t.p, name: 'N', series: 1 }), /cannot be changed/);
  t.run('stocktaking', { fact_qty: 0 }); assert.equal(t.codes(), '');
});
test('an order gets its numbers on arrival', () => {
  const t = numbered(1), d = t.doc('order', { qty: 2 }, { supplier_id: c.byName(t.db, 'suppliers', 'S') });
  c.advanceDocument(t.db, t.u, d, 'send');
  assert.throws(() => c.advanceDocument(t.db, t.u, d, 'finish', {}), /Enter the numbers/);
  c.advanceDocument(t.db, t.u, d, 'finish', { [t.p]: 1 }, { [t.p]: one('A') }); assert.equal(t.codes(), 'A:1');
});
test('stock from before numbers can be sold, and a count gives it numbers', () => {
  const t = shop(), p = t.add('Old', 100, 50, 3);
  c.saveProduct(t.db, t.u, { id: p, name: 'Old', series: 1 });
  t.sell({ lines: [{ product_id: p, qty: 1 }] }, 100);
  c.advanceDocument(t.db, t.u, c.saveDocument(t.db, t.u, { type: 'stocktaking', shop_id: t.s, items: [{ product_id: p, fact_qty: 2, fact_lots: one('X', 'Y') }] }), 'finish');
  assert.deepEqual(c.stockLots(t.db, p, t.s), one('X', 'Y')); assert.equal(t.st(p), 2);
  assert.throws(() => t.sell({ lines: [{ product_id: p, qty: 1 }] }, 100), /Enter the numbers/);
});
test('a file brings serial and batch numbers', () => {
  const t = shop(), load = (r: any) => c.importProducts(t.db, t.u, [{ retail: '10', ...r }], t.s), lots = (name: string) => c.stockLots(t.db, t.db.get('SELECT id FROM products WHERE name=?', name)!.id, t.s);
  load({ name: 'S', qty: '2', serial: 'A, B' }); assert.deepEqual(lots('S'), one('A', 'B'));
  load({ name: 'P', qty: '8', batch: 'L1:5, L2:3' }); load({ name: 'P', qty: '4', batch: 'L1' }); assert.deepEqual(lots('P'), [{ code: 'L1', qty: 9 }, { code: 'L2', qty: 3 }]);
  assert.throws(() => load({ name: 'S', qty: '1', batch: 'L' }), /Row 2: this product has serial numbers/);
  assert.throws(() => load({ name: 'P', qty: '8', batch: 'L1, L2' }), /write the quantity of each batch/);
});
