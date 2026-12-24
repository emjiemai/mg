import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Row = Record<string, any>;
export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const q3 = (n: number) => Math.round(n * 1000) / 1000;

export class AppError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS counters(name TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS shops(id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT DEFAULT '', phone TEXT DEFAULT '', area REAL DEFAULT 0, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS roles(id TEXT PRIMARY KEY, name TEXT NOT NULL, permissions TEXT NOT NULL, is_owner INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL, login TEXT NOT NULL UNIQUE COLLATE NOCASE, pass TEXT NOT NULL, role_id TEXT NOT NULL REFERENCES roles(id), shop_ids TEXT NOT NULL DEFAULT '[]', active INTEGER DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS categories(id TEXT PRIMARY KEY, name TEXT NOT NULL, parent_id TEXT REFERENCES categories(id));
CREATE TABLE IF NOT EXISTS attributes(id TEXT PRIMARY KEY, name TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS characteristics(id TEXT PRIMARY KEY, name TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS problems(id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, page TEXT NOT NULL, text TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS brands(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS suppliers(id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT DEFAULT '', note TEXT DEFAULT '', markup REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY, parent_id TEXT REFERENCES products(id), type TEXT NOT NULL DEFAULT 'product', name TEXT NOT NULL, sku TEXT DEFAULT '', barcode TEXT, category_id TEXT REFERENCES categories(id), brand_id TEXT REFERENCES brands(id), supplier_id TEXT REFERENCES suppliers(id), unit TEXT NOT NULL DEFAULT 'pcs', divisible INTEGER DEFAULT 0, description TEXT DEFAULT '', attributes TEXT NOT NULL DEFAULT '{}', is_variative INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, min_stock REAL DEFAULT 0, created_at TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS products_barcode ON products(barcode) WHERE barcode IS NOT NULL AND barcode <> '';
CREATE TABLE IF NOT EXISTS bundle_items(bundle_id TEXT NOT NULL REFERENCES products(id), product_id TEXT NOT NULL REFERENCES products(id), qty REAL NOT NULL, PRIMARY KEY(bundle_id, product_id));
CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id), full BLOB NOT NULL, thumb BLOB NOT NULL, sort INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS photos_p ON photos(product_id, sort);
CREATE TABLE IF NOT EXISTS prices(product_id TEXT NOT NULL REFERENCES products(id), shop_id TEXT NOT NULL REFERENCES shops(id), supply REAL NOT NULL DEFAULT 0, retail INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(product_id, shop_id));
CREATE TABLE IF NOT EXISTS stock(product_id TEXT NOT NULL REFERENCES products(id), shop_id TEXT NOT NULL REFERENCES shops(id), qty REAL NOT NULL DEFAULT 0, PRIMARY KEY(product_id, shop_id));
-- The serial or batch numbers of what is in stock. Stock from before numbers were kept has none, so they can add up to less than the quantity.
CREATE TABLE IF NOT EXISTS lots(product_id TEXT NOT NULL REFERENCES products(id), shop_id TEXT NOT NULL REFERENCES shops(id), code TEXT NOT NULL, qty REAL NOT NULL, PRIMARY KEY(product_id, shop_id, code));
CREATE TABLE IF NOT EXISTS movements(id INTEGER PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id), shop_id TEXT NOT NULL REFERENCES shops(id), qty REAL NOT NULL, kind TEXT NOT NULL, ref_id TEXT, supply REAL NOT NULL DEFAULT 0, retail INTEGER NOT NULL DEFAULT 0, user_id TEXT, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS movements_p ON movements(product_id, shop_id, at);
CREATE INDEX IF NOT EXISTS movements_at ON movements(at);
CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY, number INTEGER NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, shop_id TEXT NOT NULL REFERENCES shops(id), to_shop_id TEXT REFERENCES shops(id), supplier_id TEXT REFERENCES suppliers(id), reason TEXT DEFAULT '', comment TEXT DEFAULT '', full_count INTEGER DEFAULT 0, user_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, sent_at TEXT, finished_at TEXT);
CREATE TABLE IF NOT EXISTS document_items(id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, product_id TEXT NOT NULL REFERENCES products(id), qty REAL NOT NULL DEFAULT 0, fact_qty REAL, supply REAL NOT NULL DEFAULT 0, retail INTEGER NOT NULL DEFAULT 0, UNIQUE(doc_id, product_id));
CREATE TABLE IF NOT EXISTS cashboxes(id TEXT PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES shops(id), name TEXT NOT NULL, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS shifts(id TEXT PRIMARY KEY, cashbox_id TEXT NOT NULL REFERENCES cashboxes(id), opened_by TEXT NOT NULL, opened_at TEXT NOT NULL, opening INTEGER NOT NULL, closed_by TEXT, closed_at TEXT, expected INTEGER, counted INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS shifts_one_open ON shifts(cashbox_id) WHERE closed_at IS NULL;
CREATE TABLE IF NOT EXISTS payment_types(id TEXT PRIMARY KEY, name TEXT NOT NULL, is_cash INTEGER DEFAULT 0, active INTEGER DEFAULT 1, sort INTEGER DEFAULT 0);
-- Where a shop keeps this money in SAP, when it is not the account of the payment type itself.
CREATE TABLE IF NOT EXISTS shop_accounts(shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE, payment_type_id TEXT NOT NULL REFERENCES payment_types(id) ON DELETE CASCADE, account TEXT NOT NULL, PRIMARY KEY(shop_id, payment_type_id));
-- Where the money this employee takes is kept in SAP. It goes before the account of the shop.
CREATE TABLE IF NOT EXISTS user_accounts(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, payment_type_id TEXT NOT NULL REFERENCES payment_types(id) ON DELETE CASCADE, account TEXT NOT NULL, PRIMARY KEY(user_id, payment_type_id));
CREATE TABLE IF NOT EXISTS loyalty(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, tiers TEXT NOT NULL, is_default INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS customers(id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT UNIQUE, birth_date TEXT, gender TEXT DEFAULT '', address TEXT DEFAULT '', tags TEXT NOT NULL DEFAULT '[]', card_code TEXT UNIQUE, loyalty_id TEXT REFERENCES loyalty(id), cashback INTEGER NOT NULL DEFAULT 0, shop_id TEXT, created_at TEXT NOT NULL);
-- Transfers the owner is told about, and how far each owner has read.
CREATE TABLE IF NOT EXISTS notices(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, user_id TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS notice_reads(user_id TEXT PRIMARY KEY, seen INTEGER NOT NULL);
-- The daily cash sheet of a shop. The database itself refuses to change or remove a signed one.
CREATE TABLE IF NOT EXISTS cash_days(id TEXT PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES shops(id), date TEXT NOT NULL, opening INTEGER NOT NULL, opened_by TEXT NOT NULL, opened_at TEXT NOT NULL,
  closing INTEGER, income INTEGER, outgo INTEGER, closed_by TEXT, closed_at TEXT, signed_by TEXT, signed_at TEXT, UNIQUE(shop_id, date));
CREATE TRIGGER IF NOT EXISTS cash_days_keep BEFORE UPDATE ON cash_days WHEN OLD.signed_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'This day is signed'); END;
CREATE TRIGGER IF NOT EXISTS cash_days_stay BEFORE DELETE ON cash_days WHEN OLD.signed_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'This day is signed'); END;
CREATE TABLE IF NOT EXISTS customer_files(id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), name TEXT NOT NULL, type TEXT NOT NULL, data BLOB NOT NULL, user_id TEXT, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS customer_files_c ON customer_files(customer_id);
CREATE TABLE IF NOT EXISTS customer_notes(id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), text TEXT NOT NULL, important INTEGER DEFAULT 0, user_id TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, client_ref TEXT UNIQUE, number INTEGER NOT NULL, type TEXT NOT NULL, shop_id TEXT NOT NULL REFERENCES shops(id), cashbox_id TEXT NOT NULL REFERENCES cashboxes(id), shift_id TEXT NOT NULL REFERENCES shifts(id), cashier_id TEXT NOT NULL REFERENCES users(id), customer_id TEXT REFERENCES customers(id), parent_id TEXT REFERENCES orders(id), subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, total INTEGER NOT NULL, returned_sum INTEGER NOT NULL DEFAULT 0, refunded INTEGER NOT NULL DEFAULT 0, cashback_used INTEGER NOT NULL DEFAULT 0, cashback_earned INTEGER NOT NULL DEFAULT 0, promo_code TEXT, comment TEXT DEFAULT '', offline INTEGER DEFAULT 0, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS orders_at ON orders(at);
CREATE INDEX IF NOT EXISTS orders_customer ON orders(customer_id);
CREATE TABLE IF NOT EXISTS order_items(id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), kind TEXT NOT NULL, ref_item_id TEXT REFERENCES order_items(id), product_id TEXT NOT NULL REFERENCES products(id), seller_id TEXT, qty REAL NOT NULL, price INTEGER NOT NULL, supply_sum INTEGER NOT NULL DEFAULT 0, discount INTEGER NOT NULL, total INTEGER NOT NULL, promo_id TEXT, promo_sum INTEGER NOT NULL DEFAULT 0, returned_qty REAL NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS order_items_o ON order_items(order_id);
CREATE INDEX IF NOT EXISTS order_items_p ON order_items(product_id);
CREATE TABLE IF NOT EXISTS held(id TEXT PRIMARY KEY, number INTEGER NOT NULL, shop_id TEXT NOT NULL REFERENCES shops(id), customer_id TEXT, cart TEXT NOT NULL, until TEXT, comment TEXT DEFAULT '', user_id TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS held_items(held_id TEXT NOT NULL REFERENCES held(id) ON DELETE CASCADE, product_id TEXT NOT NULL REFERENCES products(id), shop_id TEXT NOT NULL, qty REAL NOT NULL);
CREATE TABLE IF NOT EXISTS debts(id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), order_id TEXT REFERENCES orders(id), shop_id TEXT NOT NULL REFERENCES shops(id), amount INTEGER NOT NULL, paid INTEGER NOT NULL DEFAULT 0, cancelled INTEGER NOT NULL DEFAULT 0, due_date TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gift_cards(id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, amount INTEGER NOT NULL, balance INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'new', expires_at TEXT, sold_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gift_uses(id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES gift_cards(id), order_id TEXT NOT NULL REFERENCES orders(id), amount INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS promos(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, code TEXT, starts_at TEXT, ends_at TEXT, active INTEGER DEFAULT 1, shop_ids TEXT NOT NULL DEFAULT '[]', product_ids TEXT NOT NULL DEFAULT '[]', category_ids TEXT NOT NULL DEFAULT '[]', config TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS fin_categories(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cash_ops(id TEXT PRIMARY KEY, kind TEXT NOT NULL, cashbox_id TEXT NOT NULL REFERENCES cashboxes(id), shift_id TEXT REFERENCES shifts(id), payment_type_id TEXT NOT NULL REFERENCES payment_types(id), amount INTEGER NOT NULL, category_id TEXT REFERENCES fin_categories(id), supplier_id TEXT REFERENCES suppliers(id), ref_id TEXT, comment TEXT DEFAULT '', user_id TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS cash_ops_shift ON cash_ops(shift_id);
CREATE INDEX IF NOT EXISTS cash_ops_at ON cash_ops(at);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, user_id TEXT, action TEXT NOT NULL, detail TEXT DEFAULT '', at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sap_queue(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, ref_id TEXT NOT NULL, label TEXT NOT NULL, shop_id TEXT, user_id TEXT, status TEXT NOT NULL DEFAULT 'waiting', steps TEXT NOT NULL DEFAULT '{}', tries INTEGER NOT NULL DEFAULT 0, next_at TEXT, error TEXT, sap_num TEXT, created_at TEXT NOT NULL, sent_at TEXT, UNIQUE(kind, ref_id));
CREATE INDEX IF NOT EXISTS sap_queue_s ON sap_queue(status, id);
`;
/** Columns added after the first release. An existing file gets them when the server starts. */
const COLUMNS: [table: string, column: string, type: string][] = [
  ['products', 'sap_code', 'TEXT'], ['products', 'vat', 'REAL'], ['products', 'traits', "TEXT NOT NULL DEFAULT '{}'"], ['categories', 'deleted', 'INTEGER NOT NULL DEFAULT 0'], ['brands', 'deleted', 'INTEGER NOT NULL DEFAULT 0'], ['shops', 'sap_code', 'TEXT'], ['shops', 'sap_customer', 'TEXT'], ['cashboxes', 'sap_account', 'TEXT'], ['payment_types', 'sap_account', 'TEXT'],
  ['suppliers', 'sap_code', 'TEXT'], ['customers', 'sap_code', 'TEXT'], ['fin_categories', 'sap_account', 'TEXT'],
  ['order_items', 'vat_rate', 'REAL'], ['order_items', 'vat', 'INTEGER NOT NULL DEFAULT 0'], ['orders', 'cashback_back', 'INTEGER NOT NULL DEFAULT 0'],
  ['products', 'series', 'INTEGER NOT NULL DEFAULT 0'], ['cash_days', 'takings', 'TEXT'],
  ['document_items', 'lots', "TEXT NOT NULL DEFAULT '[]'"], ['document_items', 'fact_lots', 'TEXT'], ['order_items', 'lots', "TEXT NOT NULL DEFAULT '[]'"],
  ['orders', 'void_at', 'TEXT'], ['orders', 'void_by', 'TEXT'], ['orders', 'void_reason', 'TEXT'], ['orders', 'void_order', 'TEXT'], ['payment_types', 'manual', 'INTEGER NOT NULL DEFAULT 0'],
];

export class Db {
  raw: DatabaseSync;
  private depth = 0;
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000;');
    // SQLite itself ignores case only in Latin letters.
    this.raw.function('fold', { deterministic: true }, (s) => (s == null ? null : String(s).toLowerCase()));
    this.raw.exec(SCHEMA);
    for (const [t, c, type] of COLUMNS) if (!this.all(`PRAGMA table_info(${t})`).some((x) => x.name === c)) this.raw.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`);
    // A sale is never deleted, only cancelled, and what was written then stays as it is.
    this.raw.exec(`CREATE TRIGGER IF NOT EXISTS orders_stay BEFORE DELETE ON orders BEGIN SELECT RAISE(ABORT, 'A sale cannot be deleted'); END;
      CREATE TRIGGER IF NOT EXISTS order_items_stay BEFORE DELETE ON order_items BEGIN SELECT RAISE(ABORT, 'A sale cannot be deleted'); END;
      CREATE TRIGGER IF NOT EXISTS sale_money_stays BEFORE DELETE ON cash_ops WHEN OLD.kind IN('sale','return') BEGIN SELECT RAISE(ABORT, 'A sale cannot be deleted'); END;
      CREATE TRIGGER IF NOT EXISTS orders_void_keep BEFORE UPDATE OF void_at, void_by, void_reason, void_order ON orders WHEN OLD.void_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'This sale is already cancelled'); END;`);
    // Variations made before attributes had their own list.
    this.raw.exec("INSERT INTO attributes(id,name) SELECT lower(hex(randomblob(16))), k FROM (SELECT DISTINCT j.key k FROM products p, json_each(p.attributes) j WHERE json_valid(p.attributes)) WHERE k NOT IN (SELECT name FROM attributes)");
    this.raw.exec("CREATE UNIQUE INDEX IF NOT EXISTS products_sap ON products(sap_code) WHERE sap_code IS NOT NULL AND sap_code <> ''");
  }
  all(sql: string, ...p: any[]): Row[] { return this.raw.prepare(sql).all(...p) as Row[]; }
  get(sql: string, ...p: any[]): Row | undefined { return this.raw.prepare(sql).get(...p) as Row | undefined; }
  run(sql: string, ...p: any[]) { return this.raw.prepare(sql).run(...p); }
  insert(table: string, row: Row) {
    const k = Object.keys(row);
    this.run(`INSERT INTO ${table}(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`, ...k.map((x) => row[x] ?? null));
    return row;
  }
  update(table: string, rowId: string, row: Row) {
    const k = Object.keys(row);
    if (k.length) this.run(`UPDATE ${table} SET ${k.map((x) => `${x}=?`).join(',')} WHERE id=?`, ...k.map((x) => row[x] ?? null), rowId);
  }
  /** Everything in fn happens, or none of it. Nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.depth) return fn();
    this.raw.exec('BEGIN IMMEDIATE'); this.depth++;
    try { const r = fn(); this.raw.exec('COMMIT'); return r; }
    catch (e) { this.raw.exec('ROLLBACK'); throw e; }
    finally { this.depth--; }
  }
  next(name: string): number {
    return this.get('INSERT INTO counters(name,value) VALUES(?,1) ON CONFLICT(name) DO UPDATE SET value=value+1 RETURNING value', name)!.value;
  }
  setting(key: string, fallback = ''): string { return this.get('SELECT value FROM settings WHERE key=?', key)?.value ?? fallback; }
  setSetting(key: string, value: string) { this.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, value); }
  /** Marks a record to be sent to SAP. Called inside the transaction that makes the record. */
  toSap(kind: 'sale' | 'repay' | 'cash' | 'shift' | 'stock', ref: string, label: string, shop: string, user: string, byHand = false) {
    if (this.setting('sap_on') === '1') this.insert('sap_queue', { kind, ref_id: ref, label, shop_id: shop, user_id: user, created_at: now(), status: byHand ? 'skipped' : 'waiting' });
  }
  audit(user: string | null, action: string, detail = '') { this.insert('audit', { user_id: user, action, detail, at: now() }); }
}

export function hashPassword(p: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(p, salt, 64).toString('hex')}`;
}
export function checkPassword(p: string, stored: string) {
  const [s, h] = stored.split(':');
  const want = Buffer.from(h ?? '', 'hex');
  return want.length === 64 && timingSafeEqual(want, scryptSync(p, Buffer.from(s, 'hex'), 64));
}
export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
