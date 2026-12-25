// Business rules. Every function that changes more than one row runs in a transaction.
import { AppError, Db, hashPassword, id, now, q3, type Row } from './db.ts';
import { priceCart, typedOnly, tierPercent, type LineIn, type Manual, type Promo } from '../shared/pricing.ts';
import { ALL_PERMISSIONS } from '../shared/permissions.ts';

export type User = { id: string; name: string; login: string; permissions: string[]; shop_ids: string[]; is_owner: boolean };
const need = (v: unknown, msg: string) => { if (!v) throw new AppError(msg); };
export const can = (u: User, p: string) => u.is_owner || u.permissions.includes(p);
export function must(u: User, p: string) { if (!can(u, p)) throw new AppError('You do not have permission for this', 403); }
export function mustShop(u: User, shop: string) {
  if (!u.is_owner && u.shop_ids.length && !u.shop_ids.includes(shop)) throw new AppError('You have no access to this shop', 403);
}
export const int = (v: unknown, name: string, min = 0) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < min) throw new AppError(`${name}: enter a whole number of at least ${min}`);
  return n;
};
const qtyOf = (v: unknown, name = 'Quantity', zero = false) => {
  const n = q3(Number(v));
  if (!Number.isFinite(n) || n < 0 || (!zero && n === 0)) throw new AppError(`${name} must be greater than zero`);
  return n;
};

/** A VAT rate in percent. Empty means "as in the company settings". */
export const vatRate = (v: unknown): number | null => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 99) throw new AppError('Enter a VAT rate from 0 to 99');
  return n;
};
/** Prices include VAT, so this is the part of the sum that is VAT. */
const vatIn = (sum: number, rate: number | null) => (rate ? Math.round((sum * rate) / (100 + rate)) : 0);

/* ───────── First run ───────── */
/** What this business sells. A new shop starts with these; they are edited in Products, Categories. */
const CATEGORIES = ['Accessories', 'GPS', 'Smart watches', 'Стиральная машина', 'Сушильная машина', 'Гладильная машина', 'Финишное оборудование', 'Химикаты', 'Запасные части', 'Сервисные услуги'];
/** Primus is the laundry equipment. */
const LAUNDRY = CATEGORIES.slice(3);

/** What every division starts with. Returns the owner role. */
function start(db: Db, company: string, shop: string, categories: string[]): string {
  const role = (name: string, permissions: string[], is_owner = 0) => { const r = id(); db.insert('roles', { id: r, name, permissions: JSON.stringify(permissions), is_owner }); return r; };
  const owner = role('Owner', ALL_PERMISSIONS, 1);
  // A manager does all but what is left to the owner: settings and employees, SAP, backups, signing the cash day, cancelling a sale.
  role('Manager', ALL_PERMISSIONS.filter((p) => p !== 'settings.manage'));
  role('Seller', ['sales.sell', 'sales.return', 'sales.history', 'products.view', 'customers.view', 'customers.edit']);
  createShop(db, { name: shop });
  companyPayments(db);
  for (const [name, kind] of [['Other income', 'income'], ['Rent', 'expense'], ['Salaries', 'expense'], ['Utilities', 'expense'], ['Advertising', 'expense'], ['Other expense', 'expense']]) db.insert('fin_categories', { id: id(), name, kind });
  db.insert('loyalty', { id: id(), name: 'Standard cashback', kind: 'cashback', tiers: JSON.stringify([{ from: 0, percent: 1 }]), is_default: 1 });
  for (const name of categories) byName(db, 'categories', name);
  db.setSetting('company', company);
  db.setSetting('receipt_footer', '');
  db.setSetting('three_roles', '1');
  return owner;
}
/** Data from before the roles were owner, manager and seller. A storekeeper keeps their access until somebody gives them another role: warehouse work is the manager's, who may do much more. */
export function threeRoles(db: Db) {
  if (db.setting('three_roles') || !db.get('SELECT 1 FROM roles')) return;
  db.tx(() => {
    if (!db.get("SELECT 1 FROM roles WHERE name='Seller'")) db.run("UPDATE roles SET name='Seller' WHERE name='Cashier' AND is_owner=0");
    db.run("DELETE FROM roles WHERE name='Storekeeper' AND id NOT IN(SELECT role_id FROM users)");
    if (!db.get("SELECT 1 FROM roles WHERE name='Storekeeper'")) db.setSetting('three_roles', '1');
  });
}
/** Whether any record names this employee. Signing in and changing a password are not work. The columns are read from the database, so a table added later counts too. */
export function hasWorked(db: Db, user: string): boolean {
  if (db.get("SELECT 1 FROM audit WHERE user_id=? AND action NOT IN('login','password.change') LIMIT 1", user)) return true;
  const own = ['users', 'audit', 'sessions', 'user_accounts', 'notice_reads'];
  return db.all("SELECT m.name tb, c.name col FROM sqlite_master m, pragma_table_info(m.name) c WHERE m.type='table' AND (c.name IN('user_id','cashier_id','seller_id') OR c.name LIKE '%\\_by' ESCAPE '\\')")
    .some(({ tb, col }) => !own.includes(tb) && !!db.get(`SELECT 1 FROM ${tb} WHERE ${col}=? LIMIT 1`, user));
}
/** Copies the owners into another division, so records there can name them. They have no password there: they always sign in at home. */
export function mirrorOwners(home: Db, db: Db) {
  const role_id = db.get('SELECT id FROM roles WHERE is_owner=1')?.id;
  if (!role_id) return;
  db.tx(() => {
    for (const u of home.all('SELECT u.id, u.name, u.login, u.active, u.created_at, r.is_owner FROM users u JOIN roles r ON r.id=u.role_id')) {
      const row = { name: u.name, login: u.login, role_id, pass: ':', shop_ids: '[]', active: u.is_owner && u.active ? 1 : 0 };
      if (db.get('SELECT 1 FROM users WHERE id=?', u.id)) { db.update('users', u.id, row); db.run('DELETE FROM sessions WHERE user_id=?', u.id); }
      else if (u.is_owner) db.insert('users', { id: u.id, ...row, created_at: u.created_at });
    }
  });
}
/** Prepares the second division the first time, once there is an owner. */
export function openDivision(db: Db, home: Db, name: string) {
  if (!home.get('SELECT 1 FROM users')) return;
  db.tx(() => { if (!db.get('SELECT 1 FROM roles')) start(db, name, name, LAUNDRY); mirrorOwners(home, db); primusAccounts(db); });
}

export function setup(db: Db, d: { company: string; shop: string; name: string; login: string; password: string }) {
  return db.tx(() => {
    if (db.get('SELECT 1 FROM users')) throw new AppError('Already set up', 409);
    need(d.company?.trim() && d.shop?.trim() && d.name?.trim() && d.login?.trim(), 'Fill in every field');
    need((d.password ?? '').length >= 8, 'The password needs at least 8 characters');
    const user = id(), role_id = start(db, d.company.trim(), d.shop, CATEGORIES);
    db.insert('users', { id: user, name: d.name.trim(), login: d.login.trim(), pass: hashPassword(d.password), role_id, created_at: now() });
    return user;
  });
}
export function createShop(db: Db, d: Row) {
  need(d.name?.trim(), 'Enter a shop name');
  const s = id();
  db.tx(() => {
    db.insert('shops', { id: s, name: d.name.trim(), address: d.address ?? '', phone: d.phone ?? '', area: Number(d.area) || 0 });
    db.insert('cashboxes', { id: id(), shop_id: s, name: 'Till 1' });
    // A new shop starts with the prices the other shops already use.
    db.run('INSERT INTO prices(product_id,shop_id,supply,retail) SELECT product_id,?,MAX(supply),MAX(retail) FROM prices GROUP BY product_id', s);
    branchAccounts(db);
  });
  return s;
}

/* ───────── Stock ───────── */

export const stockQty = (db: Db, p: string, s: string): number => db.get('SELECT qty FROM stock WHERE product_id=? AND shop_id=?', p, s)?.qty ?? 0;
export const heldQty = (db: Db, p: string, s: string): number =>
  db.get('SELECT COALESCE(SUM(qty),0) q FROM held_items WHERE product_id=? AND shop_id=?', p, s)!.q;
const priceRow = (db: Db, p: string, s: string) => db.get('SELECT supply,retail FROM prices WHERE product_id=? AND shop_id=?', p, s) ?? { supply: 0, retail: 0 };
const product = (db: Db, p: string) => { const r = db.get('SELECT * FROM products WHERE id=?', p); if (!r) throw new AppError('Product not found', 404); return r; };

/* Serial numbers (series 1, one for each unit) and batch numbers (series 2, one for many units). */
export type Lot = { code: string; qty: number };
export const readLots = (v: unknown): Lot[] => (typeof v === 'string' ? JSON.parse(v) : (v as Lot[] | null) ?? []);
const sumLots = (l: Lot[]) => q3(l.reduce((s, x) => s + x.qty, 0));
export const stockLots = (db: Db, p: string, s: string): Lot[] => db.all('SELECT code, qty FROM lots WHERE product_id=? AND shop_id=? ORDER BY rowid', p, s).map((x) => ({ code: x.code, qty: x.qty }));
/** Numbers as a person sent them, checked and without empty ones. */
function cleanLots(p: Row, v: unknown): Lot[] {
  const m = new Map<string, number>();
  if (p.series && Array.isArray(v)) for (const x of v) {
    const code = String(x?.code ?? '').trim();
    if (!code) continue;
    need(code.length <= 36, 'A number can have up to 36 characters');
    if (p.series === 1 && m.has(code)) throw new AppError(`${code} is listed twice`);
    m.set(code, p.series === 1 ? 1 : q3((m.get(code) ?? 0) + qtyOf(x.qty)));
  }
  return [...m].map(([code, qty]) => ({ code, qty }));
}
/** The numbers of a part of what was sent or sold. They are asked for only when it is not clear which ones they are. */
function partLots(p: Row, have: Lot[], total: number, qty: number, given: unknown): Lot[] {
  if (!p.series) return [];
  let got = cleanLots(p, given);
  if (!got.length) {
    if (qty === total) return have;
    if (have.length === 1 && have[0]!.qty === total && qty > 0) got = [{ code: have[0]!.code, qty }];
  }
  for (const g of got) if (g.qty > (have.find((h) => h.code === g.code)?.qty ?? 0)) throw new AppError(`Number ${g.code} was not among these goods: ${p.name}`);
  const rest = q3(qty - sumLots(got));
  if (rest < 0) throw new AppError(`Too many numbers: ${p.name}`);
  if (rest > q3(total - sumLots(have))) throw new AppError(`Enter the numbers: ${p.name}`);
  return got;
}
export const minusLots = (a: Lot[], b: Lot[]): Lot[] => a.map((x) => ({ code: x.code, qty: q3(x.qty - (b.find((y) => y.code === x.code)?.qty ?? 0)) })).filter((x) => x.qty > 0);
function setLot(db: Db, p: string, shop: string, code: string, change: number) {
  const qty = q3((db.get('SELECT qty FROM lots WHERE product_id=? AND shop_id=? AND code=?', p, shop, code)?.qty ?? 0) + change);
  if (qty <= 0) db.run('DELETE FROM lots WHERE product_id=? AND shop_id=? AND code=?', p, shop, code);
  else db.run('INSERT INTO lots(product_id,shop_id,code,qty) VALUES(?,?,?,?) ON CONFLICT(product_id,shop_id,code) DO UPDATE SET qty=excluded.qty', p, shop, code, qty);
}
function addLot(db: Db, p: Row, shop: string, l: Lot) {
  if (p.series === 1 && db.get('SELECT 1 FROM lots WHERE product_id=? AND code=?', p.id, l.code)) throw new AppError(`Serial number ${l.code} is already in stock: ${p.name}`, 409);
  setLot(db, p.id, shop, l.code, l.qty);
}
/** Moves the numbers along with the goods. cur is the stock before the move. An offline sale has already happened, so it is never refused. */
function moveLots(db: Db, p: Row, m: { shop: string; qty: number; lots?: Lot[]; must?: boolean; allowNegative?: boolean }, cur: number) {
  const lots = m.lots ?? [], sum = sumLots(lots), rest = q3(Math.abs(m.qty) - sum);
  if (rest < 0) throw new AppError(`Too many numbers: ${p.name}`);
  if (m.qty > 0) {
    if (m.must && rest) throw new AppError(`Enter the numbers: ${p.name}`);
    for (const l of lots) addLot(db, p, m.shop, l);
    return;
  }
  const have = stockLots(db, p.id, m.shop);
  if (!m.allowNegative) {
    for (const l of lots) if (l.qty > (have.find((h) => h.code === l.code)?.qty ?? 0)) throw new AppError(`Number ${l.code} is not in stock: ${p.name}`, 409);
    if (rest > Math.max(0, q3(cur - sumLots(have)))) throw new AppError(`Enter the numbers: ${p.name}`);
  }
  for (const l of lots) setLot(db, p.id, m.shop, l.code, -l.qty);
}
/** A count changes the numbers by the difference between what was expected and what was found, so goods sold meanwhile stay sold. */
function countLots(db: Db, p: Row, shop: string, was: Lot[], found: Lot[] | null) {
  if (!p.series) return;
  if (found) {
    for (const l of minusLots(was, found)) setLot(db, p.id, shop, l.code, -l.qty);
    for (const l of minusLots(found, was)) addLot(db, p, shop, l);
  }
  if (sumLots(stockLots(db, p.id, shop)) > Math.max(0, stockQty(db, p.id, shop))) throw new AppError(`Enter the numbers: ${p.name}`);
}

function move(db: Db, m: { product: string; shop: string; qty: number; kind: string; ref: string; user: string; supply?: number; allowNegative?: boolean; at?: string; lots?: Lot[]; must?: boolean }) {
  const p = product(db, m.product);
  if (p.type !== 'product') return;
  const cur = stockQty(db, m.product, m.shop);
  if (m.qty < 0 && !m.allowNegative) {
    const free = q3(cur - heldQty(db, m.product, m.shop));
    if (free + m.qty < -1e-9) throw new AppError(`Not enough stock: ${p.name} (available ${free})`, 409);
  }
  // A count and a load from SAP set the numbers themselves.
  if (p.series && m.kind !== 'stocktaking' && m.kind !== 'sap') moveLots(db, p, m, cur);
  const pr = priceRow(db, m.product, m.shop);
  db.run('INSERT INTO stock(product_id,shop_id,qty) VALUES(?,?,?) ON CONFLICT(product_id,shop_id) DO UPDATE SET qty=excluded.qty', m.product, m.shop, q3(cur + m.qty));
  db.insert('movements', { product_id: m.product, shop_id: m.shop, qty: q3(m.qty), kind: m.kind, ref_id: m.ref, supply: m.supply ?? pr.supply, retail: pr.retail, user_id: m.user, at: m.at ?? now() });
}

/** Makes the numbers of a product in one shop, and with them its stock, the same as in SAP. */
export function takeLots(db: Db, u: User, p: Row, shop: string, lots: Lot[]): boolean {
  const was = stockLots(db, p.id, shop), change = q3(sumLots(lots) - stockQty(db, p.id, shop));
  if (!change && !minusLots(was, lots).length && !minusLots(lots, was).length) return false;
  db.run('DELETE FROM lots WHERE product_id=? AND shop_id=?', p.id, shop);
  for (const l of lots) setLot(db, p.id, shop, l.code, l.qty);
  if (change) move(db, { product: p.id, shop, qty: change, kind: 'sap', ref: '', user: u.id, allowNegative: true });
  return true;
}
/** The stocked products behind one catalog item: itself, or the parts of a bundle. */
function parts(db: Db, p: Row): { id: string; qty: number }[] {
  if (p.type === 'service') return [];
  if (p.type === 'bundle') return db.all('SELECT product_id id, qty FROM bundle_items WHERE bundle_id=?', p.id) as any;
  return [{ id: p.id, qty: 1 }];
}
/** Incoming goods: average the supply price over the old and new units. */
function receive(db: Db, shop: string, ref: string, it: Row, qty: number, user: string, kind: string, lots: Lot[], must = true) {
  if (qty <= 0) return;
  const cur = Math.max(0, stockQty(db, it.product_id, shop)), old = priceRow(db, it.product_id, shop);
  const supply = Math.round(((cur * old.supply + qty * it.supply) / (cur + qty)) * 100) / 100;
  db.run('INSERT INTO prices(product_id,shop_id,supply,retail) VALUES(?,?,?,?) ON CONFLICT(product_id,shop_id) DO UPDATE SET supply=excluded.supply, retail=excluded.retail',
    it.product_id, shop, supply, it.retail || old.retail);
  move(db, { product: it.product_id, shop, qty, kind, ref, user, supply: it.supply, lots, must });
}

/* ───────── Products ───────── */

export function ean13(n: number) {
  const s = '20' + String(n).padStart(10, '0');
  const sum = [...s].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0);
  return s + ((10 - (sum % 10)) % 10);
}
export function saveProduct(db: Db, u: User, d: Row): string {
  must(u, 'products.edit');
  need(d.name?.trim(), 'Enter a product name');
  need(!d.ref || /^[\da-f-]{32,36}$/i.test(d.ref), 'Not found');
  return db.tx(() => {
    // Sent again after a lost answer: the product is already there.
    if (!d.id && d.ref && db.get('SELECT 1 FROM products WHERE id=?', d.ref)) return d.ref;
    const pid = d.id || d.ref || id();
    const old = d.id ? product(db, d.id) : null;
    const type = old?.type ?? d.type ?? 'product';
    const variative = old ? old.is_variative : d.is_variative ? 1 : 0;
    need(['product', 'service', 'bundle'].includes(type), 'Unknown product type');
    const barcode = String(d.barcode ?? '').trim() || (variative || d.no_barcode ? null : old?.barcode ?? ean13(db.next('barcode')));
    const clash = barcode && db.get('SELECT name FROM products WHERE barcode=? AND id<>?', barcode, pid);
    if (clash) throw new AppError(`Barcode ${barcode} already belongs to ${clash.name}`, 409);
    const row = {
      name: d.name.trim(), sku: String(d.sku ?? '').trim(), barcode, category_id: d.category_id || null, brand_id: d.brand_id || null, supplier_id: d.supplier_id || null,
      unit: d.unit || 'pcs', divisible: d.divisible ? 1 : 0, description: d.description ?? '', attributes: JSON.stringify(d.attributes ?? {}),
      traits: d.traits === undefined ? old?.traits ?? '{}' : JSON.stringify(d.traits),
      vat: d.vat === undefined ? old?.vat ?? null : vatRate(d.vat), min_stock: Number(d.min_stock) || 0, archived: d.archived ? 1 : 0,
      // 0 without numbers, 1 a serial number for each unit, 2 batch numbers.
      series: type !== 'product' ? 0 : d.series === undefined ? old?.series ?? 0 : Number(d.series),
    };
    need([0, 1, 2].includes(row.series), 'Unknown kind of numbers');
    if (old && old.series !== row.series) {
      need(!db.get('SELECT 1 FROM lots WHERE product_id=?', pid), 'Goods with numbers are still in stock, so the kind of numbers cannot be changed');
      need(!row.series || !db.get('SELECT 1 FROM bundle_items WHERE product_id=?', pid), 'A product with serial or batch numbers cannot be part of a bundle');
    }
    if (old) db.update('products', pid, row);
    else db.insert('products', { ...row, id: pid, type, parent_id: d.parent_id || null, is_variative: variative, created_at: now() });
    if (d.retail !== undefined && !variative) {
      const retail = int(d.retail || 0, 'Price');
      if (d.shop_id) mustShop(u, d.shop_id);
      const shops = d.shop_id ? [{ id: d.shop_id }] : db.all('SELECT id FROM shops');
      for (const s of shops) {
        const supply = d.supply === undefined || !can(u, 'products.cost') ? priceRow(db, pid, s.id).supply : Math.max(0, Number(d.supply) || 0);
        db.run('INSERT INTO prices(product_id,shop_id,supply,retail) VALUES(?,?,?,?) ON CONFLICT(product_id,shop_id) DO UPDATE SET supply=excluded.supply, retail=excluded.retail', pid, s.id, supply, retail);
      }
    }
    if (type === 'bundle' && (d.parts || !old)) {
      need(d.parts?.length, 'A bundle needs at least one product');
      db.run('DELETE FROM bundle_items WHERE bundle_id=?', pid);
      for (const x of d.parts) {
        const part = product(db, x.product_id);
        need(part.type === 'product' && !part.is_variative, 'A bundle can only contain ordinary products');
        need(!part.series, 'A product with serial or batch numbers cannot be part of a bundle');
        db.insert('bundle_items', { bundle_id: pid, product_id: x.product_id, qty: qtyOf(x.qty) });
      }
    }
    // A property typed on a product joins the list in catalog management.
    for (const name of Object.keys(d.attributes ?? {})) if (!db.get('SELECT 1 FROM attributes WHERE name=?', name)) db.insert('attributes', { id: id(), name });
    for (const v of d.variations ?? []) {
      const label = Object.values(v.attributes ?? {}).filter(Boolean).join(' / ');
      need(label, 'Every variation needs an attribute value');
      saveProduct(db, u, { ...row, traits: d.traits, attributes: v.attributes, name: `${row.name} / ${label}`, barcode: v.barcode, sku: v.sku || row.sku, parent_id: pid, retail: v.retail ?? d.retail, supply: v.supply ?? d.supply });
    }
    if (!old) db.audit(u.id, 'product.create', row.name);
    return pid;
  });
}
/** One change applied to many products at once. */
export function bulkProducts(db: Db, u: User, ids: string[], set: Row) {
  must(u, 'products.edit');
  need(Array.isArray(ids) && ids.length, 'Choose products');
  const row: Row = {};
  for (const [field, table] of [['category_id', 'categories'], ['brand_id', 'brands'], ['supplier_id', 'suppliers']] as const) {
    if (!set?.[field]) continue;
    const known = db.get(`SELECT 1 FROM ${table} WHERE id=?`, set[field]);
    need(known, 'Not found');
    row[field] = set[field];
  }
  if (set?.archived !== undefined) row.archived = set.archived ? 1 : 0;
  need(Object.keys(row).length, 'Nothing to change');
  db.tx(() => {
    for (const pid of ids) { product(db, pid); db.update('products', pid, row); }
    db.audit(u.id, 'product.bulk', `${ids.length}: ${Object.keys(row).join(', ')}`);
  });
}
/** Finds or creates the names used in an import file. */
export function byName(db: Db, table: 'categories' | 'brands' | 'suppliers' | 'characteristics', name?: string): string | null {
  const n = String(name ?? '').trim();
  if (!n) return null;
  // Lists made earlier may hold a name twice in different case; the same spelling comes first.
  const f = db.get(`SELECT * FROM ${table} WHERE fold(name)=fold(?) ORDER BY name<>?${table === 'suppliers' ? '' : ', deleted'} LIMIT 1`, n, n);
  if (f?.deleted) db.update(table, f.id, { deleted: 0 });
  return f ? f.id : db.insert(table, { id: id(), name: n }).id;
}
/** Loads a file. The goods go into stock, or, with order set, into a draft order to a supplier. */
export function importProducts(db: Db, u: User, rows: Row[], shop_id: string, opt: { order?: { supplier_id: string }; barcodes?: boolean; skus?: boolean } = {}) {
  must(u, 'products.edit'); must(u, 'stock.import'); mustShop(u, shop_id);
  need(rows?.length, 'The file has no rows');
  return db.tx(() => {
    const items: Row[] = [];
    const seen = new Set<string>();
    let created = 0, repriced = 0;
    const key = (v: unknown) => String(v ?? '').trim().toLowerCase();
    // Without a barcode a row is matched by SKU, or by name when it has no SKU either. Only products from before this file count.
    const before = db.all('SELECT id, name, sku FROM products WHERE is_variative=0'), used = new Set<string>();
    const index = (f: 'name' | 'sku') => { const m = new Map<string, Row[]>(); for (const p of before) if (key(p[f])) m.set(key(p[f]), [...(m.get(key(p[f])) ?? []), p]); return m; };
    const bySku = index('sku'), byTitle = index('name');
    const match = (r: Row, fail: (m: string) => void): string | null => {
      const found = (key(r.sku) ? bySku.get(key(r.sku)) : byTitle.get(key(r.name))) ?? [], same = found.filter((p) => key(p.name) === key(r.name));
      if (same.length > 1) fail(`several products are called ${String(r.name).trim()}, add a barcode`);
      // Variations share an SKU, so an unknown name among several is a new product.
      return same[0]?.id ?? (found.length === 1 ? found[0].id : null);
    };
    rows.forEach((r, i) => {
      const fail = (m: string) => { throw new AppError(`Row ${i + 2}: ${m}`); };
      if (!String(r.name ?? '').trim()) fail('name is empty');
      const retail = Number(r.retail || NaN), supply = Number(r.supply || 0), qty = Number(r.qty || 0);
      if (!Number.isSafeInteger(retail) || retail < 0) fail('retail must be a whole number');
      if (!(supply >= 0)) fail('supply must be a number');
      if (!(qty >= 0)) fail('qty must be a number');
      const code = String(r.barcode ?? '').trim();
      if (code && seen.has(code)) fail(`barcode ${code} appears twice`);
      seen.add(code);
      // Several numbers are separated by commas. A batch can carry its quantity: A12:5, B7:3.
      const split = (v: unknown) => String(v ?? '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean), serials = split(r.serial), batches = split(r.batch);
      if (serials.length && batches.length) fail('a product has either serial or batch numbers, not both');
      const series = serials.length ? 1 : batches.length ? 2 : 0;
      const lots: Lot[] = serials.length ? serials.map((x) => ({ code: x, qty: 1 })) : batches.length === 1 ? [{ code: batches[0]!, qty }] : batches.map((x) => {
        const m = /^(.+):\s*(\d+(?:\.\d+)?)$/.exec(x);
        if (!m) fail('write the quantity of each batch, for example A12:5, B7:3');
        return { code: m![1]!.trim(), qty: Number(m![2]) };
      });
      let pid = code ? db.get('SELECT id FROM products WHERE barcode=?', code)?.id : match(r, fail);
      if (pid && used.has(pid)) fail(`${String(r.name).trim()} appears twice`);
      if (!pid) {
        const unit = r.unit || 'pcs';
        // Extra columns of the file become extra fields, added on first use.
        const traits = Object.fromEntries(Object.entries(r.traits ?? {}).map(([name, value]) => [byName(db, 'characteristics', name), String(value)]));
        pid = saveProduct(db, u, { description: String(r.description ?? ''), traits, divisible: ['kg', 'g', 'm', 'l'].includes(unit), name: String(r.name), sku: String(r.sku ?? '').trim() || (opt.skus ? `A-${String(db.next('sku')).padStart(6, '0')}` : ''), barcode: code, no_barcode: opt.barcodes === false, category_id: byName(db, 'categories', r.category), brand_id: byName(db, 'brands', r.brand), supplier_id: byName(db, 'suppliers', r.supplier), unit, retail, supply, series });
        created++;
      } else if (!qty && !opt.order && retail && priceRow(db, pid, shop_id).retail !== retail) {
        // With a quantity the import document sets the price; without one it is set here.
        db.run('INSERT INTO prices(product_id,shop_id,supply,retail) VALUES(?,?,0,?) ON CONFLICT(product_id,shop_id) DO UPDATE SET retail=excluded.retail', pid, shop_id, retail);
        repriced++;
      }
      used.add(pid!);
      if (series) {
        const p = product(db, pid!);
        if (!p.series) saveProduct(db, u, { ...p, attributes: JSON.parse(p.attributes), traits: JSON.parse(p.traits), no_barcode: true, series });
        else if (p.series !== series) fail(p.series === 1 ? 'this product has serial numbers' : 'this product has batch numbers');
      }
      if (qty > 0) items.push({ product_id: pid, qty, lots, supply: r.supply ? supply : undefined, retail }); // no price given: the current one stays
    });
    if (opt.order) {
      need(items.length, 'The file has no quantities to order');
      saveDocument(db, u, { type: 'order', shop_id, supplier_id: opt.order.supplier_id, items });
    } else if (items.length) advanceDocument(db, u, saveDocument(db, u, { type: 'import', shop_id, items, comment: 'File import' }), 'finish');
    return { created, existing: rows.length - created, stocked: items.length, repriced };
  });
}

/* ───────── Warehouse documents ───────── */

export const DOC_PERM: Record<string, string> = { import: 'stock.import', order: 'stock.import', order_return: 'stock.import', transfer: 'stock.transfer', writeoff: 'stock.writeoff', stocktaking: 'stock.count', repricing: 'stock.reprice' };

export function saveDocument(db: Db, u: User, d: Row): string {
  const old = d.id ? db.get('SELECT * FROM documents WHERE id=?', d.id) : null;
  if (d.id && !old) throw new AppError('Document not found', 404);
  if (old && old.status !== 'draft') throw new AppError('Only a draft can be changed', 409);
  const type = old?.type ?? d.type;
  need(DOC_PERM[type], 'Unknown document type');
  must(u, DOC_PERM[type]);
  const shop = old?.shop_id ?? d.shop_id;
  need(shop && db.get('SELECT 1 FROM shops WHERE id=?', shop), 'Choose a shop');
  mustShop(u, shop);
  if (type === 'transfer') need(d.to_shop_id && d.to_shop_id !== shop, 'Choose a different destination shop');
  if (type === 'order' || type === 'order_return') need(d.supplier_id, 'Choose a supplier');
  if (type === 'writeoff') need(String(d.reason ?? '').trim(), 'Enter a reason');
  return db.tx(() => {
    const doc = old?.id ?? id();
    const row = { to_shop_id: type === 'transfer' ? d.to_shop_id : null, supplier_id: d.supplier_id || null, reason: d.reason ?? '', comment: d.comment ?? '', full_count: d.full_count ? 1 : 0 };
    if (old) db.update('documents', doc, row);
    else db.insert('documents', { ...row, id: doc, number: db.next(`doc_${type}`), type, status: 'draft', shop_id: shop, user_id: u.id, created_at: now() });
    const before = new Map(db.all('SELECT * FROM document_items WHERE doc_id=?', doc).map((x) => [x.product_id, x]));
    db.run('DELETE FROM document_items WHERE doc_id=?', doc);
    const seen = new Set<string>();
    for (const it of d.items ?? []) {
      const p = product(db, it.product_id);
      need(p.type === 'product' || type === 'repricing', `${p.name}: only ordinary products have stock`);
      need(!p.is_variative, `${p.name}: choose a variation`);
      need(!seen.has(p.id), `${p.name} is listed twice`);
      seen.add(p.id);
      const pr = priceRow(db, p.id, shop), prev = before.get(p.id);
      const item: Row = {
        id: prev?.id ?? id(), doc_id: doc, product_id: p.id, qty: 0, fact_qty: null, lots: JSON.stringify(cleanLots(p, it.lots)), fact_lots: null,
        supply: it.supply == null || it.supply === '' ? pr.supply : Math.max(0, Number(it.supply) || 0),
        retail: it.retail == null || it.retail === '' ? pr.retail : int(it.retail, 'Price'),
      };
      if (type === 'stocktaking') {
        item.fact_qty = qtyOf(it.fact_qty ?? 0, 'Counted quantity', true);
        // Freeze the expected quantity when the count is entered, so the till can keep selling meanwhile.
        const found = cleanLots(p, it.fact_lots);
        item.fact_lots = found.length || !item.fact_qty ? JSON.stringify(found) : null;
        const same = prev && prev.fact_qty === item.fact_qty && prev.fact_lots === item.fact_lots;
        item.qty = same ? prev.qty : stockQty(db, p.id, shop);
        item.lots = same ? prev.lots : JSON.stringify(stockLots(db, p.id, shop));
      } else if (type !== 'repricing') item.qty = qtyOf(it.qty);
      // Goods in another unsent transfer are spoken for, so two drafts cannot promise the same stock.
      if (type === 'transfer') {
        const drafted = db.get("SELECT COALESCE(SUM(i.qty),0) n FROM document_items i JOIN documents d ON d.id=i.doc_id WHERE d.type='transfer' AND d.status='draft' AND d.shop_id=? AND d.id<>? AND i.product_id=?", shop, doc, p.id)!.n;
        const free = Math.max(0, q3(stockQty(db, p.id, shop) - heldQty(db, p.id, shop) - drafted));
        if (item.qty > free + 1e-9) throw new AppError(`Not enough stock: ${p.name} (available ${free})`, 409);
      }
      db.insert('document_items', item);
    }
    return doc;
  });
}

export function advanceDocument(db: Db, u: User, docId: string, action: 'send' | 'finish' | 'cancel', facts: Record<string, number> = {}, factLots: Record<string, Lot[]> = {}) {
  need(['send', 'finish', 'cancel'].includes(action), 'Unknown action');
  return db.tx(() => {
    const doc = db.get('SELECT * FROM documents WHERE id=?', docId);
    if (!doc) throw new AppError('Document not found', 404);
    must(u, DOC_PERM[doc.type]);
    const items = db.all('SELECT * FROM document_items WHERE doc_id=?', docId);
    const mv = (it: Row, shop: string, qty: number, kind: string, lots = readLots(it.lots)) => { if (qty) move(db, { product: it.product_id, shop, qty, kind, ref: docId, user: u.id, lots }); };
    const set = (status: string) => db.update('documents', docId, { status, ...(status === 'sent' ? { sent_at: now() } : { finished_at: now() }) });
    const twoStep = doc.type === 'transfer' || doc.type === 'order';

    if (action === 'cancel') {
      if (doc.status !== 'draft' && doc.status !== 'sent') throw new AppError('This document is already closed', 409);
      mustShop(u, doc.shop_id);
      if (doc.type === 'transfer' && doc.status === 'sent') for (const it of items) mv(it, doc.shop_id, it.qty, 'transfer_back');
      set('cancelled');
    } else {
      need(items.length || (doc.type === 'stocktaking' && doc.full_count), 'Add at least one product');
      if (action === 'send') {
        if (!twoStep || doc.status !== 'draft') throw new AppError('This document cannot be sent', 409);
        mustShop(u, doc.shop_id);
        if (doc.type === 'transfer') for (const it of items) mv(it, doc.shop_id, -it.qty, 'transfer_out');
        set('sent');
      } else {
        if (doc.status !== (twoStep ? 'sent' : 'draft')) throw new AppError(twoStep ? 'Send the document first' : 'This document is already closed', 409);
        mustShop(u, doc.type === 'transfer' ? doc.to_shop_id : doc.shop_id);
        for (const it of items) {
          const p = product(db, it.product_id), sent = readLots(it.lots);
          let got = sent;
          if (twoStep) {
            it.fact = facts[it.product_id] === undefined ? it.qty : qtyOf(facts[it.product_id], 'Received quantity', true);
            if (doc.type === 'transfer') { need(it.fact <= it.qty, 'You cannot receive more than was sent'); got = partLots(p, sent, it.qty, it.fact, factLots[it.product_id]); }
            else if (factLots[it.product_id]) got = cleanLots(p, factLots[it.product_id]);
            else if (!it.fact) got = [];
            db.run('UPDATE document_items SET fact_qty=?, fact_lots=? WHERE id=?', it.fact, JSON.stringify(got), it.id);
          }
          switch (doc.type) {
            case 'import': receive(db, doc.shop_id, docId, it, it.qty, u.id, 'import', sent); break;
            case 'order': receive(db, doc.shop_id, docId, it, it.fact, u.id, 'order', got); break;
            case 'order_return': mv(it, doc.shop_id, -it.qty, 'order_return'); break;
            case 'writeoff': mv(it, doc.shop_id, -it.qty, 'writeoff'); break;
            case 'transfer': {
              const src = priceRow(db, it.product_id, doc.shop_id), dst = priceRow(db, it.product_id, doc.to_shop_id);
              receive(db, doc.to_shop_id, docId, { product_id: it.product_id, supply: src.supply, retail: dst.retail || src.retail }, it.fact, u.id, 'transfer_in', got, false);
              mv(it, doc.shop_id, q3(it.qty - it.fact), 'transfer_back', minusLots(sent, got));
              break;
            }
            case 'stocktaking': {
              const d = q3(it.fact_qty - it.qty);
              if (d) move(db, { product: it.product_id, shop: doc.shop_id, qty: d, kind: 'stocktaking', ref: docId, user: u.id, allowNegative: true });
              countLots(db, p, doc.shop_id, sent, it.fact_lots === null ? null : readLots(it.fact_lots));
              break;
            }
            case 'repricing':
              db.run('INSERT INTO prices(product_id,shop_id,supply,retail) VALUES(?,?,0,?) ON CONFLICT(product_id,shop_id) DO UPDATE SET retail=excluded.retail', it.product_id, doc.shop_id, it.retail);
              break;
          }
        }
        if (doc.type === 'stocktaking' && doc.full_count) {
          // A full count means that anything not counted is not there.
          for (const s of db.all('SELECT s.product_id, s.qty FROM stock s WHERE s.shop_id=? AND s.qty<>0 AND s.product_id NOT IN (SELECT product_id FROM document_items WHERE doc_id=?)', doc.shop_id, docId)) {
            const pr = priceRow(db, s.product_id, doc.shop_id), was = stockLots(db, s.product_id, doc.shop_id);
            db.insert('document_items', { id: id(), doc_id: docId, product_id: s.product_id, qty: s.qty, fact_qty: 0, lots: JSON.stringify(was), fact_lots: '[]', supply: pr.supply, retail: pr.retail });
            move(db, { product: s.product_id, shop: doc.shop_id, qty: -s.qty, kind: 'stocktaking', ref: docId, user: u.id, allowNegative: true });
            countLots(db, product(db, s.product_id), doc.shop_id, was, []);
          }
        }
        set('finished');
        if (doc.type !== 'repricing') db.toSap('stock', docId, `${doc.type} #${doc.number}`, doc.shop_id, u.id);
      }
    }
    // Drafts move nothing, so cancelling one is not news.
    if (doc.type === 'transfer' && !(action === 'cancel' && doc.status === 'draft')) db.run('INSERT INTO notices(kind,doc_id,user_id,at) VALUES(?,?,?,?)', { send: 'sent', finish: 'received', cancel: 'cancelled' }[action], docId, u.id, now());
    db.audit(u.id, `${doc.type}.${action}`, `#${doc.number}`);
  });
}

/* ───────── Shifts and money ───────── */

export const openShift = (db: Db, cashbox: string) => db.get('SELECT * FROM shifts WHERE cashbox_id=? AND closed_at IS NULL', cashbox);
export const cashbox = (db: Db, u: User, c: string) => { const r = c && db.get('SELECT * FROM cashboxes WHERE id=?', c); if (!r) throw new AppError('Choose a till', 404); mustShop(u, r.shop_id); return r; };
/** The company's ways to pay, in the order of the till, and the SAP account each one goes to. No account: accounting has not named one yet. */
export const PAYMENTS: [name: string, account?: string][] = [
  ['Cash'], ['Cash 999'], ['Uzcard', '57221'], ['Humo'], ['Visa', '57223'], ['Mastercard', '57204'], ['Unionpay', '57209'], ['Click', '57225'], ['Payme', '57206'], ['Paynet', '57208'], ['Uzum pay', '57227'],
];
/** Cash lies in the branch, so there every branch has its own account. */
const BRANCHES: Record<string, Record<string, string>> = { Abay: { Cash: '50210', 'Cash 999': '50211' }, Minor: { Cash: '50220', 'Cash 999': '50221' } };
/** Fills in what is missing and never replaces what was typed in Settings. */
function branchAccounts(db: Db) {
  if (db.setting('primus_accounts')) return; // Abay and Minor are Garmin's
  for (const [shop, list] of Object.entries(BRANCHES)) for (const [type, account] of Object.entries(list))
    db.run('INSERT OR IGNORE INTO shop_accounts(shop_id,payment_type_id,account) SELECT s.id, p.id, ? FROM shops s, payment_types p WHERE fold(trim(s.name))=fold(?) AND p.name=?', account, shop, type);
}
/** Primus has its own accounts. Its cash lies with the seller who took it. */
const PRIMUS: Record<string, string> = { Uzcard: '57101', Click: '57155', Payme: '57106', 'Bank transfer': '51110' };
const SELLERS: [name: RegExp, accounts: Record<string, string>][] = [
  [/g.?iyosiddin|[гғ]иёсиддин/i, { Cash: '50110', 'Cash 999': '50111' }], [/abdukarim|абдукарим/i, { Cash: '50120', 'Cash 999': '50121' }],
];
/** Gives a known Primus seller their cash accounts, unless others were typed or the accounts are somebody else's already. */
export function sellerAccounts(db: Db, user: string) {
  const u = db.get('SELECT u.name, r.is_owner FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?', user), known = u && !u.is_owner && SELLERS.find(([name]) => name.test(u.name));
  if (known) for (const [type, account] of Object.entries(known[1])) if (!db.get('SELECT 1 FROM user_accounts WHERE account=?', account)) db.run('INSERT OR IGNORE INTO user_accounts(user_id,payment_type_id,account) SELECT ?, id, ? FROM payment_types WHERE name=?', user, account, type);
}
/** Once: puts the Primus accounts where Garmin's were filled in. What was typed in Settings stays. */
function primusAccounts(db: Db) {
  if (db.setting('primus_accounts')) return;
  const garmin = Object.fromEntries(PAYMENTS);
  for (const p of db.all('SELECT id, name, sap_account FROM payment_types')) if (!p.sap_account || p.sap_account === garmin[p.name]) db.update('payment_types', p.id, { sap_account: PRIMUS[p.name] ?? null });
  for (const list of Object.values(BRANCHES)) for (const account of Object.values(list)) db.run('DELETE FROM shop_accounts WHERE account=?', account);
  for (const u of db.all('SELECT id FROM users')) sellerAccounts(db, u.id);
  db.setSetting('primus_accounts', '1');
}
/** The SAP account of a payment, for a query with cash_ops x (who took the money), payment_types p and cashboxes b. The account of a till is for ordinary cash only. */
export const ACCOUNT_OF = `COALESCE((SELECT account FROM user_accounts WHERE user_id=x.user_id AND payment_type_id=p.id), (SELECT account FROM shop_accounts WHERE shop_id=b.shop_id AND payment_type_id=p.id),
  CASE WHEN COALESCE(b.sap_account,'')<>'' AND p.id=(SELECT id FROM payment_types WHERE is_cash=1 ORDER BY sort LIMIT 1) THEN b.sap_account ELSE p.sap_account END)`;
/** Paid by bank transfer: accounting enters the whole receipt in SAP by hand. So are later returns of it, or the two would not fit together. For a query with orders o. */
export const BY_HAND = `EXISTS(WITH RECURSIVE up(id) AS (SELECT o.id UNION SELECT y.parent_id FROM orders y JOIN up ON y.id=up.id WHERE y.parent_id IS NOT NULL)
  SELECT 1 FROM cash_ops x JOIN payment_types p ON p.id=x.payment_type_id WHERE x.ref_id IN(SELECT id FROM up) AND x.kind IN('sale','return') AND p.manual=1)`;
const isManual = (db: Db, type: string) => !!db.get('SELECT 1 FROM payment_types WHERE id=? AND manual=1', type);
/** Adds them once. After that they can be changed in Settings, and a restart leaves those changes alone. */
export function companyPayments(db: Db) {
  db.tx(() => {
    const had = Number(db.setting('company_payments')) || 0;
    if (had >= 3) return;
    if (had < 2) PAYMENTS.forEach(([name, account], sort) => {
      const x = db.get('SELECT id FROM payment_types WHERE fold(name)=fold(?)', name), row = { sort, ...(account ? { sap_account: account } : {}) };
      if (x) db.update('payment_types', x.id, row); else db.insert('payment_types', { id: id(), name, is_cash: name.startsWith('Cash') ? 1 : 0, ...row });
    });
    if (had < 2) branchAccounts(db);
    db.insert('payment_types', { id: id(), name: 'Bank transfer', manual: 1, sort: PAYMENTS.length });
    db.setSetting('company_payments', '3');
  });
}
export const cashType = (db: Db) => db.get('SELECT id FROM payment_types WHERE is_cash=1 ORDER BY sort LIMIT 1')!.id as string;
const payType = (db: Db, p: string) => need(p && db.get('SELECT 1 FROM payment_types WHERE id=?', p), 'Choose a payment type');
export function shiftCash(db: Db, s: Row): number {
  return s.opening + db.get('SELECT COALESCE(SUM(o.amount),0) a FROM cash_ops o JOIN payment_types t ON t.id=o.payment_type_id WHERE o.shift_id=? AND t.is_cash=1', s.id)!.a;
}
/* ───────── The daily cash sheet ───────── */

/** Cash that came into and left a shop's tills from one moment to another. */
export function cashFlow(db: Db, shop: string, from: string, to: string): { income: number; outgo: number } {
  return db.get(`SELECT COALESCE(SUM(MAX(o.amount,0)),0) income, COALESCE(SUM(MAX(-o.amount,0)),0) outgo FROM cash_ops o JOIN payment_types t ON t.id=o.payment_type_id JOIN cashboxes c ON c.id=o.cashbox_id
    WHERE t.is_cash=1 AND c.shop_id=? AND o.at>=? AND o.at<=?`, shop, from, to) as { income: number; outgo: number };
}
/** Everything received in that time, by every way of paying. */
export function takings(db: Db, shop: string, from: string, to: string): { name: string; amount: number }[] {
  return db.all(`SELECT t.name, SUM(o.amount) amount FROM cash_ops o JOIN payment_types t ON t.id=o.payment_type_id JOIN cashboxes c ON c.id=o.cashbox_id
    WHERE o.amount>0 AND c.shop_id=? AND o.at>=? AND o.at<=? GROUP BY t.id ORDER BY t.sort`, shop, from, to) as { name: string; amount: number }[];
}
export function openCashDay(db: Db, u: User, d: Row, date: string): string {
  must(u, 'sales.sell'); need(d.shop_id && db.get('SELECT 1 FROM shops WHERE id=?', d.shop_id), 'Choose a shop'); mustShop(u, d.shop_id);
  const opening = int(d.opening, 'Counted cash');
  return db.tx(() => {
    if (db.get('SELECT 1 FROM cash_days WHERE shop_id=? AND closed_at IS NULL', d.shop_id)) throw new AppError('Close the previous day first', 409);
    if (db.get('SELECT 1 FROM cash_days WHERE shop_id=? AND date=?', d.shop_id, date)) throw new AppError('This day is already opened', 409);
    const day = id();
    db.insert('cash_days', { id: day, shop_id: d.shop_id, date, opening, opened_by: u.id, opened_at: now() });
    db.audit(u.id, 'cash_day.open', `${date}: ${opening}`);
    return day;
  });
}
/** Closing records what was counted. It can be corrected until the owner signs. */
export function closeCashDay(db: Db, u: User, dayId: string, d: Row) {
  must(u, 'sales.sell');
  const closing = int(d.closing, 'Counted cash');
  db.tx(() => {
    const day = db.get('SELECT * FROM cash_days WHERE id=?', dayId);
    if (!day) throw new AppError('Day not found', 404);
    mustShop(u, day.shop_id);
    if (day.signed_at) throw new AppError('This day is signed', 409);
    const at = now();
    db.update('cash_days', dayId, { closing, takings: JSON.stringify(takings(db, day.shop_id, day.opened_at, at)), ...cashFlow(db, day.shop_id, day.opened_at, at), closed_by: u.id, closed_at: at });
    db.audit(u.id, 'cash_day.close', `${day.date}: ${closing}`);
  });
}
export function signCashDay(db: Db, u: User, dayId: string) {
  if (!u.is_owner) throw new AppError('You do not have permission for this', 403);
  db.tx(() => {
    const day = db.get('SELECT * FROM cash_days WHERE id=?', dayId);
    if (!day) throw new AppError('Day not found', 404);
    if (day.signed_at) throw new AppError('This day is signed', 409);
    if (!day.closed_at) throw new AppError('Close the day first', 409);
    db.update('cash_days', dayId, { signed_by: u.id, signed_at: now() });
    db.audit(u.id, 'cash_day.sign', `${day.date}: ${day.closing}`);
  });
}

/** The screens have no shifts. Sales are still filed under one, which is opened here by itself. */
export const currentShift = (db: Db, u: User, cashbox: string): Row => openShift(db, cashbox)
  ?? (db.insert('shifts', { id: id(), cashbox_id: cashbox, opened_by: u.id, opened_at: now(), opening: 0 }), openShift(db, cashbox)!);
export function startShift(db: Db, u: User, d: Row) {
  must(u, 'shift.manage'); cashbox(db, u, d.cashbox_id);
  if (openShift(db, d.cashbox_id)) throw new AppError('This till already has an open shift', 409);
  const s = id();
  db.insert('shifts', { id: s, cashbox_id: d.cashbox_id, opened_by: u.id, opened_at: now(), opening: int(d.opening ?? 0, 'Opening cash') });
  return s;
}
export function endShift(db: Db, u: User, d: Row) {
  must(u, 'shift.manage'); cashbox(db, u, d.cashbox_id);
  return db.tx(() => {
    const s = openShift(db, d.cashbox_id);
    if (!s) throw new AppError('No open shift', 409);
    const expected = shiftCash(db, s), counted = int(d.counted, 'Counted cash');
    db.update('shifts', s.id, { closed_at: now(), closed_by: u.id, expected, counted });
    db.audit(u.id, 'shift.close', `expected ${expected}, counted ${counted}`);
    if (counted !== expected) db.toSap('shift', s.id, String(counted - expected), db.get('SELECT shop_id FROM cashboxes WHERE id=?', d.cashbox_id)!.shop_id, u.id);
    return { id: s.id, expected, counted, difference: counted - expected };
  });
}
function cashOp(db: Db, u: User, o: Row, otherType = '') {
  const x = db.insert('cash_ops', { id: id(), shift_id: openShift(db, o.cashbox_id)?.id ?? null, user_id: u.id, at: now(), comment: '', ...o });
  // Money of a sale goes to SAP with the sale. A move between tills is one record there, made from its first half.
  if (!['sale', 'return', 'transfer_in'].includes(x.kind)) db.toSap(x.kind === 'debt_repay' ? 'repay' : 'cash', x.id, `${x.kind} ${x.amount}`, db.get('SELECT shop_id FROM cashboxes WHERE id=?', x.cashbox_id)!.shop_id, u.id, isManual(db, x.payment_type_id) || isManual(db, otherType)
    || (x.kind === 'debt_repay' && !!db.get(`SELECT 1 FROM debts d JOIN orders o ON o.id=d.order_id WHERE d.id=? AND ${BY_HAND}`, x.ref_id)));
  return x.id;
}
export function moneyOperation(db: Db, u: User, d: Row) {
  must(u, 'finance.edit'); cashbox(db, u, d.cashbox_id);
  const amount = int(d.amount, 'Amount', 1);
  payType(db, d.payment_type_id);
  return db.tx(() => {
    const base = { cashbox_id: d.cashbox_id, payment_type_id: d.payment_type_id, comment: d.comment ?? '' };
    switch (d.kind) {
      case 'income': case 'expense':
        need(d.category_id && db.get('SELECT 1 FROM fin_categories WHERE id=? AND kind=?', d.category_id, d.kind), 'Choose a category');
        cashOp(db, u, { ...base, kind: d.kind, category_id: d.category_id, amount: d.kind === 'income' ? amount : -amount }); break;
      case 'supplier_pay':
        need(d.supplier_id && db.get('SELECT 1 FROM suppliers WHERE id=?', d.supplier_id), 'Choose a supplier');
        cashOp(db, u, { ...base, kind: 'supplier_pay', supplier_id: d.supplier_id, amount: -amount }); break;
      case 'collection': cashOp(db, u, { ...base, kind: 'collection', amount: -amount }); break;
      case 'transfer': {
        cashbox(db, u, d.to_cashbox_id);
        const to = d.to_payment_type_id || d.payment_type_id, ref = id();
        payType(db, to);
        need(d.to_cashbox_id !== d.cashbox_id || to !== d.payment_type_id, 'Choose a different destination');
        cashOp(db, u, { ...base, kind: 'transfer_out', amount: -amount, ref_id: ref }, to);
        cashOp(db, u, { ...base, kind: 'transfer_in', amount, cashbox_id: d.to_cashbox_id, payment_type_id: to, ref_id: ref }); break;
      }
      default: throw new AppError('Unknown operation');
    }
    db.audit(u.id, `money.${d.kind}`, String(amount));
  });
}
export function supplierBalance(db: Db, s: string) {
  const got = db.get(`SELECT COALESCE(SUM(CASE d.type WHEN 'order_return' THEN -i.qty WHEN 'order' THEN COALESCE(i.fact_qty,i.qty) ELSE i.qty END * i.supply),0) a
    FROM documents d JOIN document_items i ON i.doc_id=d.id WHERE d.supplier_id=? AND d.status='finished' AND d.type IN('import','order','order_return')`, s)!.a;
  const paid = -db.get("SELECT COALESCE(SUM(amount),0) a FROM cash_ops WHERE kind='supplier_pay' AND supplier_id=?", s)!.a;
  return { received: Math.round(got), paid: paid || 0, owed: Math.round(got) - paid };
}

/* ───────── Customers ───────── */

export function saveCustomer(db: Db, u: User, d: Row): string {
  must(u, 'customers.edit');
  need(d.name?.trim(), 'Enter a name');
  const phone = String(d.phone ?? '').replace(/[^\d+]/g, '') || null;
  const clash = phone && db.get('SELECT name FROM customers WHERE phone=? AND id<>?', phone, d.id ?? '');
  if (clash) throw new AppError(`This phone already belongs to ${clash.name}`, 409);
  const row = { name: d.name.trim(), phone, birth_date: d.birth_date || null, gender: d.gender ?? '', address: d.address ?? '', tags: JSON.stringify(d.tags ?? []), loyalty_id: d.loyalty_id || null };
  if (d.id) { db.update('customers', d.id, row); return d.id; }
  const c = id();
  db.insert('customers', { ...row, id: c, loyalty_id: row.loyalty_id ?? db.get('SELECT id FROM loyalty WHERE is_default=1')?.id ?? null, card_code: ean13(db.next('card') + 9_000_000_000), shop_id: d.shop_id ?? null, created_at: now() });
  return c;
}
/** Net purchases of a customer, which decide the loyalty level. */
export const customerSpent = (db: Db, c: string): number => db.get('SELECT COALESCE(SUM(total),0) t FROM orders WHERE customer_id=?', c)!.t;
export function customerLoyalty(db: Db, c: Row) {
  const l = c.loyalty_id && db.get('SELECT * FROM loyalty WHERE id=?', c.loyalty_id);
  if (!l) return { kind: null as string | null, percent: 0, name: '' };
  return { kind: l.kind as string, name: l.name as string, percent: tierPercent(JSON.parse(l.tiers), customerSpent(db, c.id)) };
}
export const debtLeft = (d: Row): number => d.amount - d.paid - d.cancelled;
/* ───────── Customer documents: passport or ID copies ───────── */

/** The type is read from the file itself, never taken from the sender. */
const SIGNS: [type: string, start: number[]][] = [['image/jpeg', [0xff, 0xd8, 0xff]], ['image/png', [0x89, 0x50, 0x4e, 0x47]], ['application/pdf', [0x25, 0x50, 0x44, 0x46]]];
export function addCustomerFile(db: Db, u: User, customerId: string, d: Row): string {
  must(u, 'customers.edit');
  const who = db.get('SELECT name FROM customers WHERE id=?', customerId);
  if (!who) throw new AppError('Customer not found', 404);
  const data = Buffer.from(typeof d.data === 'string' ? d.data : '', 'base64');
  const type = SIGNS.find(([, start]) => start.every((x, i) => data[i] === x))?.[0];
  need(type, 'Choose a photo or a PDF');
  need(data.length <= 5_000_000, 'The file is too large');
  return db.tx(() => {
    need(db.get('SELECT COUNT(*) n FROM customer_files WHERE customer_id=?', customerId)!.n < 5, 'A customer can have up to 5 files');
    const fid = id(); db.insert('customer_files', { id: fid, customer_id: customerId, name: String(d.name ?? '').trim().slice(0, 120) || 'file', type, data, user_id: u.id, at: now() });
    db.audit(u.id, 'customer.file.add', who.name);
    return fid;
  });
}
export function removeCustomerFile(db: Db, u: User, fileId: string) {
  must(u, 'customers.edit');
  const f = db.get('SELECT c.name FROM customer_files x JOIN customers c ON c.id=x.customer_id WHERE x.id=?', fileId);
  if (!f) throw new AppError('File not found', 404);
  db.run('DELETE FROM customer_files WHERE id=?', fileId);
  db.audit(u.id, 'customer.file.delete', f.name);
}

/* ───────── Product photos ───────── */

const jpeg = (v: unknown, max: number): Buffer => {
  const b = Buffer.from(typeof v === 'string' ? v : '', 'base64');
  need(b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, 'This is not a photo');
  need(b.length <= max, 'The photo is too large');
  return b;
};
export function addPhoto(db: Db, u: User, productId: string, d: Row) {
  must(u, 'products.edit'); product(db, productId);
  const full = jpeg(d.full, 2_000_000), thumb = jpeg(d.thumb, 100_000);
  return db.tx(() => {
    const x = db.get('SELECT COUNT(*) n, COALESCE(MAX(sort),-1) top FROM photos WHERE product_id=?', productId)!;
    need(x.n < 10, 'A product can have up to 10 photos');
    const pid = id(); db.insert('photos', { id: pid, product_id: productId, full, thumb, sort: x.top + 1 });
    return pid;
  });
}
export function mainPhoto(db: Db, u: User, photoId: string) {
  must(u, 'products.edit');
  const p = db.get('SELECT product_id FROM photos WHERE id=?', photoId);
  if (!p) throw new AppError('Photo not found', 404);
  db.run('UPDATE photos SET sort=(SELECT MIN(sort)-1 FROM photos WHERE product_id=?) WHERE id=?', p.product_id, photoId);
}

/** Takes one payment for everything a customer owes in this shop, the earliest due date first. */
export function repayAll(db: Db, u: User, d: Row) {
  must(u, 'debts.manage');
  const box = cashbox(db, u, d.cashbox_id); let left = int(d.amount, 'Amount', 1);
  return db.tx(() => {
    const list = db.all('SELECT * FROM debts WHERE customer_id=? AND shop_id=? ORDER BY due_date IS NULL, due_date, at', d.customer_id ?? '', box.shop_id).filter((x) => debtLeft(x) > 0);
    const owed = list.reduce((s, x) => s + debtLeft(x), 0);
    need(left <= owed, `Only ${owed} is left to pay`);
    for (const x of list) { if (!left) break; const part = Math.min(left, debtLeft(x)); repayDebt(db, u, { ...d, debt_id: x.id, amount: part }); left -= part; }
  });
}
export function repayDebt(db: Db, u: User, d: Row) {
  must(u, 'debts.manage'); cashbox(db, u, d.cashbox_id); payType(db, d.payment_type_id);
  const amount = int(d.amount, 'Amount', 1);
  return db.tx(() => {
    const debt = db.get('SELECT * FROM debts WHERE id=?', d.debt_id);
    if (!debt) throw new AppError('Debt not found', 404);
    mustShop(u, debt.shop_id);
    need(amount <= debtLeft(debt), `Only ${debtLeft(debt)} is left to pay`);
    currentShift(db, u, d.cashbox_id);
    db.update('debts', debt.id, { paid: debt.paid + amount });
    cashOp(db, u, { kind: 'debt_repay', cashbox_id: d.cashbox_id, payment_type_id: d.payment_type_id, amount, ref_id: debt.id });
  });
}

/* ───────── Sales ───────── */

export function loadPromos(db: Db): Promo[] {
  return db.all('SELECT * FROM promos').map((p) => ({ ...p, shop_ids: JSON.parse(p.shop_ids), product_ids: JSON.parse(p.product_ids), category_ids: JSON.parse(p.category_ids), config: JSON.parse(p.config) })) as any;
}
export type SaleIn = {
  client_ref: string; cashbox_id: string; held_id?: string | null; customer_id?: string | null; promo_code?: string | null; comment?: string;
  lines: { product_id: string; qty: number; seller_id?: string | null; manual?: Manual | null; price?: number; lots?: Lot[] }[];
  cart_manual?: Manual | null;
  returns?: { item_id: string; qty: number; lots?: Lot[] }[];
  payments: { payment_type_id: string; amount: number }[];
  cashback?: number; gift?: { code: string; amount: number } | null; debt?: { amount: number; due_date?: string | null } | null;
  /** Set for sales made while the till had no connection. */
  offline?: { at: string } | null;
};
type RetLine = { item: Row; qty: number; lots: Lot[]; sum: number; supply: number; discount: number };

/** The numbers of a sold line that have not come back yet. */
export const lotsLeft = (db: Db, item: Row): Lot[] => db.all('SELECT lots FROM order_items WHERE ref_item_id=?', item.id).reduce<Lot[]>((left, x) => minusLots(left, readLots(x.lots)), readLots(item.lots));
function planReturn(db: Db, u: User, list: SaleIn['returns']) {
  if (!list?.length) return null;
  must(u, 'sales.return');
  const lines: RetLine[] = [];
  let order: Row | undefined;
  const seen = new Set<string>();
  for (const r of list) {
    const item = db.get("SELECT * FROM order_items WHERE id=? AND kind='sale'", r.item_id);
    if (!item) throw new AppError('Sold item not found', 404);
    need(!seen.has(item.id), 'An item is listed twice'); seen.add(item.id);
    need(!order || order.id === item.order_id, 'Return items from one receipt at a time');
    order ??= db.get('SELECT * FROM orders WHERE id=?', item.order_id)!;
    const qty = qtyOf(r.qty), done = item.returned_qty;
    need(q3(done + qty) <= item.qty, 'You cannot return more than was sold');
    // Cumulative rounding: returning everything in pieces gives back exactly what was paid.
    const part = (v: number) => Math.round((v * (done + qty)) / item.qty) - Math.round((v * done) / item.qty);
    lines.push({ item, qty, lots: partLots(product(db, item.product_id), lotsLeft(db, item), q3(item.qty - done), qty, r.lots), sum: part(item.total), supply: part(item.supply_sum), discount: part(item.discount) });
  }
  const o = order!;
  mustShop(u, o.shop_id);
  const sum = lines.reduce((s, l) => s + l.sum, 0);
  // What the original receipt charged for goods (an exchange receipt nets returned goods off its total).
  const sold = db.get("SELECT SUM(total) t FROM order_items WHERE order_id=? AND kind='sale'", o.id)!.t;
  const share = (v: number) => (sold ? Math.round((v * (o.returned_sum + sum)) / sold) - Math.round((v * o.returned_sum) / sold) : 0);
  const cashbackBack = share(o.cashback_used), cashbackLost = share(o.cashback_earned);
  const debt = db.get('SELECT * FROM debts WHERE order_id=?', o.id);
  const debtCancel = debt ? Math.min(debtLeft(debt), sum - cashbackBack) : 0;
  return { order: o, lines, sum, cashbackBack, cashbackLost, debt, debtCancel, money: sum - cashbackBack - debtCancel };
}

function quoteLines(db: Db, u: User, d: SaleIn, shop: string, at: string) {
  const customer = d.customer_id ? db.get('SELECT * FROM customers WHERE id=?', d.customer_id) : undefined;
  if (d.customer_id && !customer) throw new AppError('Customer not found', 404);
  const loyalty = customer ? customerLoyalty(db, customer) : { kind: null, percent: 0, name: '' };
  if (d.cart_manual?.value || d.lines.some((l) => l.manual?.value)) must(u, 'sales.discount');
  const products = d.lines.map((l) => {
    const p = product(db, l.product_id);
    need(!p.is_variative, `${p.name}: choose a variation`);
    need(!p.archived || d.offline, `${p.name} is archived`);
    const qty = qtyOf(l.qty);
    need(p.divisible || Number.isInteger(qty), `${p.name} is sold in whole units`);
    return { p, qty, price: d.offline && l.price !== undefined ? int(l.price, 'Price') : (priceRow(db, p.id, shop).retail as number) };
  });
  const input: LineIn[] = products.map((x, i) => ({ product_id: x.p.id, parent_id: x.p.parent_id, category_id: x.p.category_id, qty: x.qty, price: x.price, manual: d.lines[i].manual }));
  const quote = priceCart(input, { promos: typedOnly(loadPromos(db)), shopId: shop, now: at, code: d.promo_code, cartManual: d.cart_manual });
  return { customer, loyalty, products, quote };
}

/** What the customer has to pay (positive) or gets back (negative), before any payment is chosen. */
export function quoteSale(db: Db, u: User, d: SaleIn) {
  const box = cashbox(db, u, d.cashbox_id);
  const { quote, loyalty, customer } = quoteLines(db, u, { ...d, lines: d.lines ?? [] }, box.shop_id, now());
  const ret = planReturn(db, u, d.returns);
  return { ...quote, due: quote.total - (ret?.money ?? 0), returned: ret?.sum ?? 0, returned_cashback: ret?.cashbackBack ?? 0, returned_debt: ret?.debtCancel ?? 0, loyalty, cashback_balance: customer?.cashback ?? 0 };
}

export function createSale(db: Db, u: User, d: SaleIn) {
  need(d.client_ref, 'Missing receipt reference');
  return db.tx(() => {
    const dup = db.get('SELECT id,number FROM orders WHERE client_ref=?', d.client_ref);
    if (dup) return { id: dup.id as string, number: dup.number as number, duplicate: true };
    const box = cashbox(db, u, d.cashbox_id), shop = box.shop_id as string;
    const shift = currentShift(db, u, d.cashbox_id);
    const lines = d.lines ?? [];
    need(lines.length || d.returns?.length, 'The receipt is empty');
    if (lines.length) must(u, 'sales.sell');
    if (d.returns?.length) need(String(d.comment ?? '').trim(), 'Write why the goods are coming back');
    const offline = d.offline ?? null;
    if (offline) need(!Number.isNaN(Date.parse(offline.at)) && Date.parse(offline.at) <= Date.now() + 60_000 && !d.returns?.length && !d.cashback && !d.gift && !d.debt, 'This sale cannot be made offline');
    const at = offline ? new Date(offline.at).toISOString() : now();
    const { customer, loyalty, products, quote } = quoteLines(db, u, { ...d, lines }, shop, at);
    const ret = planReturn(db, u, d.returns);
    if (ret) need(ret.order.shop_id === shop, 'Return the items in the shop that sold them');
    const buyer = customer?.id ?? ret?.order.customer_id ?? null;

    const due = quote.total - (ret?.money ?? 0);
    const cashback = int(d.cashback ?? 0, 'Cashback'), gift = d.gift ? int(d.gift.amount, 'Gift card', 1) : 0, debt = d.debt ? int(d.debt.amount, 'Debt', 1) : 0;
    const pays = (d.payments ?? []).filter((p) => p.amount !== 0);
    for (const p of pays) {
      need(Number.isSafeInteger(p.amount) && (offline ? p.amount > 0 : Math.sign(p.amount) === Math.sign(due)), 'Wrong payment amount');
      payType(db, p.payment_type_id);
    }
    const paid = pays.reduce((s, p) => s + p.amount, 0);
    if (cashback) need(customer && cashback <= customer.cashback, 'Not enough cashback');
    if (debt) { must(u, 'sales.debt'); need(customer, 'Choose a customer to sell on credit'); }
    if (cashback + gift + debt > Math.max(0, due)) throw new AppError('The payment is larger than the total');
    const covered = paid + cashback + gift + debt;
    // An offline receipt was already paid, so it is recorded with the money that was really taken.
    if (covered !== due && !offline) throw new AppError(`Payment does not match: ${due} to pay, ${covered} entered`);
    if (offline && paid !== quote.total) {
      const gap = quote.total - paid; // prices or promotions changed after the till went offline
      if (gap > 0) { let run = 0, given = 0; const was = quote.total; for (const l of quote.lines) { run += l.total; const t = Math.round((gap * run) / was); l.total -= t - given; given = t; } }
      else quote.lines[0].total -= gap;
      quote.total = paid; quote.discount = quote.subtotal - paid;
      db.audit(u.id, 'sale.offline_difference', String(gap));
    }

    const order = id(), type = !ret ? 'SALE' : lines.length ? 'EXCHANGE' : 'RETURN';
    const earned = customer && loyalty.kind === 'cashback' ? Math.floor((Math.max(0, quote.total - cashback) * loyalty.percent) / 100) : 0;
    const number = db.next('order');
    db.insert('orders', {
      id: order, client_ref: d.client_ref, number, type, shop_id: shop, cashbox_id: box.id, shift_id: shift.id, cashier_id: u.id, customer_id: buyer, parent_id: ret?.order.id ?? null,
      subtotal: quote.subtotal, discount: quote.discount, total: quote.total - (ret?.sum ?? 0), refunded: ret?.money ?? 0, cashback_back: ret?.cashbackBack ?? 0, cashback_used: cashback, cashback_earned: earned,
      promo_code: d.promo_code || null, comment: d.comment ?? '', offline: offline ? 1 : 0, at,
    });
    if (d.held_id) db.run('DELETE FROM held WHERE id=? AND shop_id=?', d.held_id, shop);

    if (ret) {
      for (const l of ret.lines) {
        db.insert('order_items', { id: id(), order_id: order, kind: 'return', ref_item_id: l.item.id, product_id: l.item.product_id, seller_id: l.item.seller_id, qty: l.qty, price: l.item.price, supply_sum: l.supply, discount: l.discount, total: l.sum, vat_rate: l.item.vat_rate, vat: vatIn(l.sum, l.item.vat_rate), lots: JSON.stringify(l.lots) });
        db.run('UPDATE order_items SET returned_qty=? WHERE id=?', q3(l.item.returned_qty + l.qty), l.item.id);
        for (const x of parts(db, product(db, l.item.product_id))) move(db, { product: x.id, shop, qty: q3(x.qty * l.qty), kind: 'return', ref: order, user: u.id, lots: l.lots });
      }
      db.run('UPDATE orders SET returned_sum=returned_sum+? WHERE id=?', ret.sum, ret.order.id);
      if (ret.debtCancel) db.run('UPDATE debts SET cancelled=cancelled+? WHERE id=?', ret.debtCancel, ret.debt!.id);
      if (ret.order.customer_id) db.run('UPDATE customers SET cashback=cashback+? WHERE id=?', ret.cashbackBack - ret.cashbackLost, ret.order.customer_id);
    }
    const common = vatRate(db.setting('vat'));
    lines.forEach((l, i) => {
      const { p, qty, price } = products[i], ql = quote.lines[i], rate = p.vat ?? common, lots = cleanLots(p, l.lots);
      let cost = p.type === 'service' ? priceRow(db, p.id, shop).supply * qty : 0;
      for (const x of parts(db, p)) {
        cost += priceRow(db, x.id, shop).supply * x.qty * qty;
        move(db, { product: x.id, shop, qty: -q3(x.qty * qty), kind: 'sale', ref: order, user: u.id, at, allowNegative: !!offline, lots });
      }
      db.insert('order_items', { id: id(), order_id: order, kind: 'sale', product_id: p.id, seller_id: l.seller_id || u.id, qty, price, supply_sum: Math.round(cost), discount: ql.base - ql.total, total: ql.total, vat_rate: rate, vat: vatIn(ql.total, rate), promo_id: ql.promo_id, promo_sum: ql.promo, lots: JSON.stringify(lots) });
    });
    for (const p of pays) cashOp(db, u, { kind: p.amount > 0 ? 'sale' : 'return', cashbox_id: box.id, payment_type_id: p.payment_type_id, amount: p.amount, ref_id: order, at });
    if (customer && (cashback || earned)) db.run('UPDATE customers SET cashback=cashback+? WHERE id=?', earned - cashback, customer.id);
    if (gift) {
      const g = db.get('SELECT * FROM gift_cards WHERE code=?', d.gift!.code.trim());
      if (!g || g.status !== 'active') throw new AppError('This gift card is not active');
      need(!g.expires_at || g.expires_at >= now().slice(0, 10), 'This gift card has expired');
      need(gift <= g.balance, `The gift card has only ${g.balance} left`);
      db.update('gift_cards', g.id, { balance: g.balance - gift, status: g.balance === gift ? 'used' : 'active' });
      db.insert('gift_uses', { id: id(), card_id: g.id, order_id: order, amount: gift });
    }
    if (debt) db.insert('debts', { id: id(), customer_id: customer!.id, order_id: order, shop_id: shop, amount: debt, due_date: d.debt!.due_date || null, at });
    db.toSap('sale', order, `${type} #${number}`, shop, u.id, !!db.get(`SELECT 1 FROM orders o WHERE o.id=? AND ${BY_HAND}`, order));
    return { id: order, number, duplicate: false };
  });
}

/** A wrong sale is not deleted. It stays with who cancelled it and why, and a full return dated today takes back its goods and money, so finished days do not change. */
export function voidSale(db: Db, u: User, orderId: string, d: Row) {
  if (!u.is_owner) throw new AppError('Only the owner can cancel a sale', 403);
  const reason = String(d.reason ?? '').trim().slice(0, 500);
  need(reason, 'Write the reason');
  return db.tx(() => {
    const o = db.get('SELECT * FROM orders WHERE id=?', orderId);
    if (!o) throw new AppError('Receipt not found', 404);
    mustShop(u, o.shop_id);
    if (o.void_at) throw new AppError('This sale is already cancelled', 409);
    need(o.type === 'SALE', 'Only a sale can be cancelled');
    const items = db.all("SELECT id, qty, returned_qty FROM order_items WHERE order_id=? AND kind='sale'", o.id), returns = items.map((i) => ({ item_id: i.id as string, qty: i.qty as number }));
    need(!items.some((i) => i.returned_qty > 0), 'Some goods of this sale were already returned. Return the rest instead');
    // The money goes back the way it came. What was paid by gift card, or repaid on a debt later, goes back in cash, as in any return.
    const pays = db.all("SELECT payment_type_id, SUM(amount) amount FROM cash_ops WHERE ref_id=? AND kind='sale' GROUP BY payment_type_id ORDER BY rowid", o.id) as { payment_type_id: string; amount: number }[];
    const rest = planReturn(db, u, returns)!.money - pays.reduce((s, p) => s + p.amount, 0);
    if (rest) { const cash = cashType(db), p = pays.find((x) => x.payment_type_id === cash); if (p) p.amount += rest; else pays.push({ payment_type_id: cash, amount: rest }); }
    const back = createSale(db, u, { client_ref: `void:${o.id}`, cashbox_id: o.cashbox_id, lines: [], returns, payments: pays.map((p) => ({ ...p, amount: -p.amount })), comment: reason });
    db.update('orders', o.id, { void_at: now(), void_by: u.id, void_reason: reason, void_order: back.id });
    db.audit(u.id, 'sale.cancel', `#${o.number}: ${reason}`);
    return back;
  });
}

export function holdCart(db: Db, u: User, d: Row): string {
  must(u, 'sales.sell'); mustShop(u, d.shop_id);
  need(d.cart?.lines?.length, 'The receipt is empty');
  return db.tx(() => {
    const h = id();
    if (d.replaces) db.run('DELETE FROM held WHERE id=? AND shop_id=?', d.replaces, d.shop_id);
    db.insert('held', { id: h, number: db.next('held'), shop_id: d.shop_id, customer_id: d.cart.customer?.id ?? null, cart: JSON.stringify(d.cart), until: d.until || null, comment: d.comment ?? '', user_id: u.id, at: now() });
    for (const l of d.cart.lines) for (const x of parts(db, product(db, l.product_id))) {
      const qty = q3(x.qty * qtyOf(l.qty));
      if (stockQty(db, x.id, d.shop_id) - heldQty(db, x.id, d.shop_id) < qty) throw new AppError(`Not enough stock: ${product(db, x.id).name}`, 409);
      db.insert('held_items', { held_id: h, product_id: x.id, shop_id: d.shop_id, qty });
    }
    return h;
  });
}
export function sellGiftCard(db: Db, u: User, d: Row) {
  must(u, 'sales.sell'); cashbox(db, u, d.cashbox_id); payType(db, d.payment_type_id);
  return db.tx(() => {
    const g = db.get('SELECT * FROM gift_cards WHERE code=?', String(d.code ?? '').trim());
    if (!g) throw new AppError('Gift card not found', 404);
    need(g.status === 'new', 'This gift card was already sold');
    currentShift(db, u, d.cashbox_id);
    db.update('gift_cards', g.id, { status: 'active', sold_at: now() });
    // Money in, but not revenue: revenue is counted when the card is spent.
    cashOp(db, u, { kind: 'gift_sale', cashbox_id: d.cashbox_id, payment_type_id: d.payment_type_id, amount: g.amount, ref_id: g.id });
  });
}
