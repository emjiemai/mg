// Fills data/demo.db with invented trading data. It never touches data/shop.db.
// Demo sign-in, all with the password "demo-demo": demo (owner), manager, aziza / bekzod / dilnoza (cashiers), sklad (storekeeper).
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { hashPassword, Db } from './db.ts';
import * as c from './core.ts';

const file = resolve(import.meta.dirname, '../data/demo.db');
for (const x of ['', '-wal', '-shm']) rmSync(file + x, { force: true });
const db = new Db(file);
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];

db.raw.exec('BEGIN');
(db as any).depth = 1;
const uid = c.setup(db, { company: 'MG Demo', shop: 'Chilonzor', name: 'Demo Owner', login: 'demo', password: 'demo-demo' });
const u: c.User = { id: uid, name: 'Demo Owner', login: 'demo', permissions: [], shop_ids: [], is_owner: true };
c.createShop(db, { name: 'Yunusobod', address: 'Demo street 12' });
const shops = db.all('SELECT * FROM shops ORDER BY rowid'), boxes = db.all('SELECT * FROM cashboxes ORDER BY rowid'), pays = db.all('SELECT * FROM payment_types ORDER BY sort');
const cashier = db.get("SELECT id FROM roles WHERE name='Cashier'")!.id;
['Aziza', 'Bekzod', 'Dilnoza'].forEach((name, i) => db.insert('users', { id: `seller-${i}`, name, login: name.toLowerCase(), pass: 'disabled:', role_id: cashier, active: 0, created_at: new Date().toISOString() }));
const sellers = ['seller-0', 'seller-1', 'seller-2'];

const goods: [string, string, string, number, number, string[]?][] = [
  ['Linen shirt', 'Shirts', 'Navoi', 289000, 150000, ['S', 'M', 'L', 'XL']], ['Oxford shirt', 'Shirts', 'Navoi', 319000, 170000, ['M', 'L', 'XL']], ['Cotton T-shirt', 'T-shirts', 'Samo', 119000, 52000, ['S', 'M', 'L']],
  ['Slim jeans', 'Trousers', 'Denim 21', 399000, 210000, ['30', '32', '34']], ['Chino trousers', 'Trousers', 'Samo', 349000, 180000, ['30', '32', '34']],
  ['Wool coat', 'Outerwear', 'Navoi', 1290000, 720000, ['M', 'L']], ['Rain jacket', 'Outerwear', 'Samo', 690000, 380000, ['M', 'L']],
  ['Leather belt', 'Accessories', 'Charm', 149000, 60000], ['Wool scarf', 'Accessories', 'Charm', 129000, 55000], ['Socks, 3 pairs', 'Accessories', 'Samo', 49000, 18000], ['Leather sneakers', 'Shoes', 'Qadam', 590000, 330000, ['40', '41', '42', '43']], ['Chelsea boots', 'Shoes', 'Qadam', 890000, 510000, ['41', '42', '43']],
];
const sup = [c.byName(db, 'suppliers', 'Textile Trade')!, c.byName(db, 'suppliers', 'Shoe House')!];
const sold: string[] = [];
for (const [name, cat, brand, retail, supply, sizes] of goods) {
  const p = c.saveProduct(db, u, { name, category_id: c.byName(db, 'categories', cat), brand_id: c.byName(db, 'brands', brand), supplier_id: sup[cat === 'Shoes' ? 1 : 0], sku: name.slice(0, 3).toUpperCase() + '-' + (sold.length + 1), retail, supply, min_stock: 4, is_variative: sizes ? 1 : 0, variations: sizes?.map((s) => ({ attributes: { Size: s } })) });
  if (sizes) sold.push(...db.all('SELECT id FROM products WHERE parent_id=?', p).map((x) => x.id)); else sold.push(p);
}
db.run('UPDATE products SET min_stock=4 WHERE is_variative=0');
c.saveProduct(db, u, { name: 'Trouser hemming', type: 'service', retail: 40000 });
shops.forEach((s, i) => sup.forEach((supplier_id) => {
  const items = sold.map((p) => db.get('SELECT p.id product_id, p.supplier_id, r.supply, r.retail FROM products p JOIN prices r ON r.product_id=p.id AND r.shop_id=? WHERE p.id=?', s.id, p)!).filter((x) => x.supplier_id === supplier_id).map((x) => ({ product_id: x.product_id, supply: x.supply, retail: x.retail, qty: 14 + Math.floor(rnd() * 26) - i * 4 }));
  c.advanceDocument(db, u, c.saveDocument(db, u, { type: 'import', shop_id: s.id, supplier_id, items }), 'finish');
}));
const first = ['Akmal', 'Malika', 'Jasur', 'Nigora', 'Sardor', 'Kamola', 'Otabek', 'Zarina', 'Rustam', 'Lola'], last = ['Karimov(a)', 'Aliyev(a)', 'Yusupov(a)', 'Rahimov(a)'];
const people = Array.from({ length: 36 }, (_, i) => c.saveCustomer(db, u, { name: `${pick(first)} ${pick(last)}`, phone: `+99800000${String(1000 + i)}`, shop_id: shops[0].id }));
db.insert('promos', { id: 'demo-promo', name: '10% off accessories', kind: 'PERCENT', config: '{"percent":10}', category_ids: JSON.stringify([c.byName(db, 'categories', 'Accessories')]), created_at: new Date().toISOString() });
boxes.forEach((b) => c.startShift(db, u, { cashbox_id: b.id, opening: 500000 }));

const nowMs = Date.now(), DAY = 86_400_000;
let n = 0;
for (let d = 45; d >= 0; d--) for (const [i, b] of boxes.entries()) {
  const today = Math.floor((nowMs + 5 * 3_600_000) / DAY) * DAY - 5 * 3_600_000 - d * DAY;
  for (let k = 0; k < 2 + Math.floor(rnd() * (i ? 2 : 4)); k++) {
    const at = new Date(today + (10 + rnd() * 10) * 3_600_000);
    if (at.getTime() > nowMs) continue;
    const free = sold.filter((p) => c.stockQty(db, p, b.shop_id) > 0);
    if (!free.length) continue;
    const lines = [...new Set([pick(free), ...(rnd() > 0.6 ? [pick(free)] : [])])].map((product_id) => ({ product_id, qty: 1, seller_id: pick(sellers) }));
    const base = { client_ref: `demo-${++n}`, cashbox_id: b.id, customer_id: rnd() > 0.45 ? pick(people) : null, lines };
    const due = c.quoteSale(db, u, { ...base, payments: [] }).due;
    const o = c.createSale(db, u, { ...base, payments: [{ payment_type_id: pick(pays).id, amount: due }] });
    for (const [t, f] of [['orders', 'id'], ['cash_ops', 'ref_id'], ['movements', 'ref_id']]) db.run(`UPDATE ${t} SET at=? WHERE ${f}=?`, at.toISOString(), o.id);
  }
}
const start = new Date(nowMs - 46 * DAY).toISOString();
db.run("UPDATE movements SET at=? WHERE kind='import'", start);
db.run("UPDATE documents SET created_at=?, finished_at=? WHERE type='import'", start, start);
people.forEach((p, i) => db.run('UPDATE customers SET created_at=? WHERE id=?', new Date(nowMs - i * 2 * DAY).toISOString(), p));
db.run('UPDATE shifts SET opened_at=?', new Date(nowMs - 3 * 3_600_000).toISOString());
const buy = sold.find((p) => c.stockQty(db, p, shops[0].id) > 2)!;
const price = c.quoteSale(db, u, { client_ref: 'x', cashbox_id: boxes[0].id, lines: [{ product_id: buy, qty: 1 }], payments: [] }).due;
c.createSale(db, u, { client_ref: 'demo-debt', cashbox_id: boxes[0].id, customer_id: people[0], lines: [{ product_id: buy, qty: 1 }], payments: [], debt: { amount: price, due_date: new Date(nowMs + 10 * DAY).toISOString().slice(0, 10) } });
for (const [i, days] of [[1, -6], [1, 4], [2, 2]] as const) {
  const p = sold.find((x) => c.stockQty(db, x, shops[0].id) > 2)!, sum = c.quoteSale(db, u, { client_ref: 'x', cashbox_id: boxes[0].id, lines: [{ product_id: p, qty: 1 }], payments: [] }).due;
  c.createSale(db, u, { client_ref: `demo-debt-${i}${days}`, cashbox_id: boxes[0].id, customer_id: people[i], lines: [{ product_id: p, qty: 1 }], payments: [], debt: { amount: sum, due_date: new Date(nowMs + days * DAY).toISOString().slice(0, 10) } });
}
const rent = db.get("SELECT id FROM fin_categories WHERE name='Rent'")!.id;
c.moneyOperation(db, u, { kind: 'expense', cashbox_id: boxes[0].id, payment_type_id: pays[1].id, category_id: rent, amount: 6000000, comment: 'Demo rent' });
db.raw.exec('COMMIT');
// Ready for the pretend SAP: codes for everything except one product, so the SAP page has something to show.
db.setSetting('vat', '12');
db.all('SELECT id FROM products WHERE is_variative=0 ORDER BY name').forEach((p, i) => { if (i !== 3) db.update('products', p.id, { sap_code: `D${String(i + 1).padStart(4, '0')}` }); });
db.all('SELECT id FROM shops ORDER BY rowid').forEach((s, i) => db.update('shops', s.id, { sap_code: `0${i + 1}` }));
db.all('SELECT id FROM cashboxes ORDER BY rowid').forEach((b, i) => db.update('cashboxes', b.id, { sap_account: `5010${i + 1}` }));
db.all('SELECT id FROM payment_types ORDER BY sort').forEach((p, i) => db.update('payment_types', p.id, { sap_account: `511${i}0` }));
db.all('SELECT id FROM suppliers ORDER BY rowid').forEach((p, i) => db.update('suppliers', p.id, { sap_code: `V00${i + 1}` }));
db.all('SELECT id FROM fin_categories ORDER BY rowid').forEach((p, i) => db.update('fin_categories', p.id, { sap_account: `94${i}00` }));
db.setSetting('sap_config', JSON.stringify({ walkin: 'RETAIL', pricelist: 1, vat: { 12: 'S12' }, accounts: { cashback: '94900', gift: '63100', clearing: '57100', collection: '50000', shift: '94800', stock: '94700' } }));
db.setSetting('sap_on', '1');
const pass = hashPassword('demo-demo'), shopIds = db.all('SELECT id FROM shops ORDER BY rowid').map((s) => s.id), roleId = (name: string) => db.get('SELECT id FROM roles WHERE name=?', name)!.id;
// Aziza works only in the first shop, Bekzod only in the second, Dilnoza in both.
[[shopIds[0]], [shopIds[1]], []].forEach((shops, i) => db.update('users', `seller-${i}`, { pass, active: 1, shop_ids: JSON.stringify(shops) }));
for (const [name, login, role] of [['Demo Manager', 'manager', 'Manager'], ['Demo Storekeeper', 'sklad', 'Storekeeper']] as const) db.insert('users', { id: login, name, login, pass, role_id: roleId(role), created_at: new Date().toISOString() });
console.log(`Demo data ready: ${n} receipts. Logins: demo, manager, aziza, bekzod, dilnoza, sklad. Password for all: demo-demo`);
