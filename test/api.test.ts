import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from '../server/db.ts';
import { createApp } from '../server/app.ts';
import { localDay, REPORTS } from '../server/reports.ts';

function client(app: ReturnType<typeof createApp>) {
  let cookie = '';
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(`http://localhost${path}`, { method, headers: { host: 'localhost', cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: (await r.json()) as any };
  };
}

test('whole trading day over the API, and every report agrees with it', async () => {
  const db = new Db(':memory:'), app = createApp(db), api = client(app);
  assert.equal((await api('GET', '/api/boot')).status, 401);
  assert.equal((await api('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' })).status, 200);
  assert.equal((await api('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'x', password: 'test-password' })).status, 409);
  assert.equal((await api('POST', '/api/shops', { name: 'B' }, { origin: 'https://evil.example' })).status, 403);
  const boot = (await api('GET', '/api/boot')).data, shop = boot.shops[0].id, till = boot.cashboxes[0].id, cash = boot.payment_types[0].id;
  await api('POST', '/api/shifts/open', { cashbox_id: till, opening: 0 });
  assert.deepEqual((await api('POST', '/api/products/import', { shop_id: shop, rows: [{ name: 'Cup', retail: '1000', supply: '400', qty: '10', category: 'Home', supplier: 'S' }] })).data, { created: 1, existing: 0, stocked: 1, repriced: 0 });
  const cup = (await api('GET', '/api/catalog')).data.products[0];
  assert.equal(cup.qty, 10);
  const cu = (await api('POST', '/api/customers', { name: 'Ann', phone: '+998901112233' })).data.id;
  const sale = await api('POST', '/api/sales', { client_ref: '1', cashbox_id: till, customer_id: cu, lines: [{ product_id: cup.id, qty: 3 }], payments: [{ payment_type_id: cash, amount: 3000 }] });
  assert.equal(sale.status, 200);
  const receipt = (await api('GET', `/api/sales/${sale.data.id}`)).data;
  assert.equal((await api('POST', '/api/sales', { client_ref: '2', cashbox_id: till, lines: [], comment: 'Too small', returns: [{ item_id: receipt.items[0].id, qty: 1 }], payments: [{ payment_type_id: cash, amount: -1000 }] })).status, 200);
  const cat = boot.fin_categories.find((x: any) => x.kind === 'expense').id;
  await api('POST', '/api/money', { kind: 'expense', cashbox_id: till, payment_type_id: cash, category_id: cat, amount: 200 });
  const off = (await api('POST', '/api/documents', { type: 'writeoff', reason: 'Broken', shop_id: shop, items: [{ product_id: cup.id, qty: 1 }] })).data.id;
  assert.equal((await api('POST', `/api/documents/${off}/finish`, {})).status, 200);

  const day = localDay(), rep = async (n: string) => { const r = await api('GET', `/api/reports/${n}?from=${day}&to=${day}`); assert.equal(r.status, 200, `${n}: ${JSON.stringify(r.data)}`); return r.data; };
  for (const n of Object.keys(REPORTS)) await rep(n);
  for (const n of ['summary', 'sellers', 'products', 'categories', 'brands', 'suppliers', 'customers']) { const t = (await rep(n)).totals; assert.deepEqual([t.gross, t.returned_sum, t.net, t.cost, t.profit, t.average], [3000, 1000, 2000, 800, 1200, 3000], n); }
  const pnl = Object.fromEntries((await rep('pnl')).rows.map((r: any) => [r.row, r.amount]));
  assert.equal(pnl['Net profit'], 1200 - 200 - 400);
  const flow = (await rep('cashflow')).totals; assert.equal(flow.in - flow.out, 1800);
  const perf = (await rep('performance')).rows[0]; assert.deepEqual([perf.begin, perf.came, perf.sold, perf.returned, perf.off, perf.end], [0, 10, 3, 1, 1, 7]);
  assert.equal((await rep('stock')).totals.qty, 7);
  const dash = (await api('GET', `/api/dashboard?from=${day}&to=${day}`)).data; assert.equal(dash.now.net, 2000); assert.equal(dash.now.new_customers, 1);
  assert.equal((await api('POST', '/api/shifts/close', { cashbox_id: till, counted: 1800 })).data.difference, 0);
});

test('a cashier cannot see costs, reports, settings or other shops', async () => {
  const db = new Db(':memory:'), app = createApp(db), owner = client(app), cashier = client(app);
  await owner('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' });
  const b = (await owner('POST', '/api/shops', { name: 'B' })).data.id;
  const s = (await owner('GET', '/api/settings')).data, boot = (await owner('GET', '/api/boot')).data, a = boot.shops[0].id;
  await owner('POST', '/api/products', { name: 'Cup', retail: 1000, supply: 400 });
  const role = s.roles.find((r: any) => r.name === 'Cashier').id;
  assert.equal((await owner('POST', '/api/users', { name: 'C', login: 'cash', password: 'test-password', role_id: role, shop_ids: [a] })).status, 200);
  assert.equal((await cashier('POST', '/api/login', { login: 'cash', password: 'nope' })).status, 401);
  assert.equal((await cashier('POST', '/api/login', { login: 'CASH', password: 'test-password' })).status, 200);
  assert.deepEqual((await cashier('GET', '/api/boot')).data.shops.map((x: any) => x.id), [a]);
  assert.equal((await cashier('GET', '/api/catalog')).data.products[0].supply, null);
  for (const p of ['/api/reports/pnl', '/api/dashboard', '/api/settings', `/api/catalog?shop=${b}`, '/api/money', '/api/suppliers']) assert.equal((await cashier('GET', p)).status, 403, p);
  assert.equal((await cashier('POST', '/api/users', { name: 'X', login: 'x', password: 'test-password', role_id: s.roles[0].id })).status, 403);
  const me = s.users[0];
  assert.equal((await owner('POST', '/api/users', { ...me, active: false })).status, 409);
});

test('login is throttled after repeated failures', async () => {
  const db = new Db(':memory:'), api = client(createApp(db));
  await api('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' });
  for (let i = 0; i < 5; i++) assert.equal((await api('POST', '/api/login', { login: 'owner', password: 'bad' })).status, 401);
  assert.equal((await api('POST', '/api/login', { login: 'owner', password: 'test-password' })).status, 429);
});

test('an employee changes their own password; other devices are signed out', async () => {
  const db = new Db(':memory:'), app = createApp(db), one = client(app), two = client(app), boss = client(app);
  await boss('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' });
  assert.equal((await one('GET', '/api/account')).status, 401);
  const role = (await boss('GET', '/api/settings')).data.roles.find((r: any) => r.name === 'Cashier').id;
  await boss('POST', '/api/users', { name: 'C', login: 'cash', password: 'test-password', role_id: role });
  for (const x of [one, two]) await x('POST', '/api/login', { login: 'cash', password: 'test-password' });
  const a = (await one('GET', '/api/account')).data; assert.deepEqual([a.name, a.role, a.shops, a.others], ['C', 'Cashier', null, 1]);
  assert.equal((await one('POST', '/api/account/password', { current: 'nope', password: 'another-password' })).status, 400);
  assert.equal((await one('POST', '/api/account/password', { current: 'test-password', password: 'short' })).status, 400);
  assert.equal((await two('GET', '/api/account')).status, 200);
  assert.equal((await one('POST', '/api/account/password', { current: 'test-password', password: 'another-password' })).status, 200);
  assert.equal((await two('GET', '/api/account')).status, 401);
  assert.equal((await one('GET', '/api/account')).data.others, 0);
  assert.equal((await boss('GET', '/api/account')).status, 200);
  assert.equal((await two('POST', '/api/login', { login: 'cash', password: 'test-password' })).status, 401);
  assert.equal((await two('POST', '/api/login', { login: 'cash', password: 'another-password' })).status, 200);
  await one('POST', '/api/account/sign-out-others', {}); assert.equal((await two('GET', '/api/account')).status, 401);
  for (let i = 0; i < 5; i++) await one('POST', '/api/account/password', { current: 'bad', password: 'another-password' });
  assert.equal((await one('POST', '/api/account/password', { current: 'another-password', password: 'third-password' })).status, 429);
});

test('online setup needs the code, and only an owner can download the data', async () => {
  const app = createApp(new Db(':memory:'), { setupCode: 'secret-code' }), owner = client(app), d = { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' };
  assert.equal((await owner('POST', '/api/setup', d)).status, 403);
  assert.equal((await owner('POST', '/api/setup', { ...d, code: 'wrong' })).status, 403);
  assert.equal((await owner('GET', '/api/backup')).status, 401);
  assert.equal((await owner('POST', '/api/setup', { ...d, code: 'secret-code' })).status, 200);
  const manager = (await owner('GET', '/api/settings')).data.roles.find((r: any) => r.name === 'Manager').id;
  await owner('POST', '/api/users', { name: 'M', login: 'boss', password: 'test-password', role_id: manager, shop_ids: [], active: 1 });
  const other = client(app);
  assert.equal((await other('POST', '/api/login', { login: 'boss', password: 'test-password' })).status, 200);
  assert.equal((await other('GET', '/api/backup')).status, 403);
});

test('a report to the developer is saved first, then delivered', async () => {
  const got: string[] = [], db = new Db(':memory:');
  let down = false;
  const api = client(createApp(db, { report: async (text) => { if (down) throw new Error('offline'); got.push(text); } }));
  await api('POST', '/api/setup', { company: 'T', shop: 'A', name: 'Olim', login: 'owner', password: 'test-password' });
  assert.equal((await api('POST', '/api/problems', { text: '  ' })).status, 400);
  assert.deepEqual((await api('POST', '/api/problems', { text: 'Till froze', page: 'sales/new' })).data, { sent: true });
  assert.equal(got[0], 'T\nOlim · /sales/new\n\nTill froze');
  down = true;
  assert.deepEqual((await api('POST', '/api/problems', { text: 'Again' })).data, { sent: false });
  assert.deepEqual((await api('GET', '/api/problems')).data.map((r: any) => [r.text, r.sent]), [['Again', 0], ['Till froze', 1]]);
});

test('a file can become a draft order, without stock, barcodes or repeats', async () => {
  const db = new Db(':memory:'), api = client(createApp(db));
  await api('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' });
  const boot = (await api('GET', '/api/boot')).data, shop = boot.shops[0].id;
  await api('POST', '/api/lists/suppliers', { name: 'Maker' });
  const supplier_id = (await api('GET', '/api/boot')).data.suppliers[0].id;
  const send = (rows: unknown[]) => api('POST', '/api/products/import', { shop_id: shop, rows, options: { order: { supplier_id }, barcodes: false, skus: true } });
  assert.equal((await send([{ name: 'Band', retail: '500' }])).status, 400);
  assert.equal((await api('GET', '/api/catalog')).data.products.length, 0, 'a refused file leaves nothing behind');
  assert.equal((await send([{ name: 'Band', retail: '500', supply: '200', qty: '4' }])).status, 200);
  const p = (await api('GET', '/api/catalog')).data.products[0];
  assert.deepEqual([p.qty, p.barcode, p.sku], [0, null, 'A-000001']);
  const [doc] = (await api('GET', '/api/documents?type=order')).data;
  assert.deepEqual([doc.status, doc.ordered, doc.received, doc.supplier], ['draft', 4, 0, 'Maker']);
});

test('catalog lists delete softly, renaming reaches variations, and bulk changes apply to all', async () => {
  const db = new Db(':memory:'), api = client(createApp(db));
  await api('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' });
  const category = (await api('POST', '/api/lists/categories', { name: 'Shoes' })).data.id;
  const field = (await api('POST', '/api/lists/characteristics', { name: 'Box number' })).data.id;
  const made = await api('POST', '/api/products', { name: 'Boot', category_id: category, retail: 100, is_variative: 1, traits: { [field]: 'B-7' }, variations: [{ attributes: { Size: '41' } }, { attributes: { Size: '42' } }] });
  assert.equal(made.status, 200);
  const list = async (name: string) => (await api('GET', '/api/boot')).data[name];
  const rows = async () => (await api('GET', '/api/catalog')).data.products.filter((p: any) => !p.is_variative);
  const [size] = await list('attributes');
  assert.equal(size.name, 'Size');
  await api('POST', '/api/lists/attributes', { id: size.id, name: 'EU size' });
  assert.deepEqual((await rows()).map((p: any) => [p.attributes, p.traits]), [[{ 'EU size': '41' }, { [field]: 'B-7' }], [{ 'EU size': '42' }, { [field]: 'B-7' }]]);

  assert.equal((await api('DELETE', `/api/lists/categories/${category}`, {})).status, 200);
  assert.equal((await list('categories')).find((x: any) => x.id === category).deleted, 1);
  assert.equal((await rows())[0].category_id, category, 'products keep a deleted category');
  await api('POST', '/api/lists/categories', { id: category, deleted: 0 });
  assert.equal((await list('categories')).find((x: any) => x.id === category).deleted, 0);

  const brand_id = (await api('POST', '/api/lists/brands', { name: 'Acme' })).data.id, ids = (await rows()).map((p: any) => p.id);
  assert.equal((await api('POST', '/api/products/bulk', { ids: [...ids, 'missing'], set: { brand_id } })).status, 404);
  assert.equal((await rows())[0].brand_id, null, 'one bad product changes nothing');
  assert.equal((await api('POST', '/api/products/bulk', { ids, set: { brand_id, archived: 1 } })).status, 200);
  assert.deepEqual((await rows()).map((p: any) => [p.brand_id, p.archived]), [[brand_id, 1], [brand_id, 1]]);
  assert.equal((await api('POST', '/api/products/bulk', { ids, set: {} })).status, 400);
});

test('owners are told about transfers by others; nobody else sees the notices', async () => {
  const db = new Db(':memory:'), app = createApp(db), owner = client(app), keeper = client(app);
  await owner('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' });
  await owner('POST', '/api/shops', { name: 'B' });
  const boot = (await owner('GET', '/api/boot')).data, [a, b] = boot.all_shops.map((s: any) => s.id);
  const role_id = boot.roles?.find((r: any) => r.name === 'Storekeeper')?.id ?? db.get("SELECT id FROM roles WHERE name='Storekeeper'")!.id;
  await owner('POST', '/api/users', { name: 'K', login: 'keeper', password: 'test-password', role_id, shop_ids: [] });
  await keeper('POST', '/api/login', { login: 'keeper', password: 'test-password' });
  const product_id = (await owner('POST', '/api/products', { name: 'Cup', retail: 10 })).data.id;
  const stock = (await owner('POST', '/api/documents', { type: 'import', shop_id: a, items: [{ product_id, qty: 5 }] })).data.id;
  await owner('POST', `/api/documents/${stock}/finish`, {});
  const doc = (await keeper('POST', '/api/documents', { type: 'transfer', shop_id: a, to_shop_id: b, items: [{ product_id, qty: 3 }] })).data.id;
  await keeper('POST', `/api/documents/${doc}/send`, {});
  assert.equal((await owner('GET', '/api/notices/count')).data.unread, 1);
  const [row] = (await owner('GET', '/api/notices')).data.rows;
  assert.deepEqual([row.kind, row.from_shop, row.to_shop, row.units, row.unread], ['sent', 'A', 'B', 3, true]);
  await owner('POST', '/api/notices/seen', { up_to: row.id });
  assert.equal((await owner('GET', '/api/notices/count')).data.unread, 0);
  assert.equal((await keeper('GET', '/api/notices')).status, 403);
});

test('transfers cannot promise more than the shop has, even while still drafts', async () => {
  const db = new Db(':memory:'), owner = client(createApp(db));
  await owner('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' });
  await owner('POST', '/api/shops', { name: 'B' });
  const [a, b] = (await owner('GET', '/api/boot')).data.all_shops.map((s: any) => s.id);
  const product_id = (await owner('POST', '/api/products', { name: 'Cup', retail: 10 })).data.id;
  const stock = (await owner('POST', '/api/documents', { type: 'import', shop_id: a, items: [{ product_id, qty: 170 }] })).data.id;
  await owner('POST', `/api/documents/${stock}/finish`, {});
  const transfer = (qty: number, id?: string) => owner('POST', '/api/documents', { id, type: 'transfer', shop_id: a, to_shop_id: b, items: [{ product_id, qty }] });
  const first = (await transfer(100)).data.id, second = await transfer(100);
  assert.equal(second.status, 409);
  assert.match(second.data.error, /available 70/);
  assert.equal((await transfer(100, first)).status, 200, 'a draft does not compete with itself');
  assert.equal((await transfer(70)).status, 200);
  assert.equal((await owner('POST', `/api/documents/${first}/send`, {})).status, 200);
  assert.equal((await transfer(1)).status, 409);
});

test('leftover stock lists every product in every warehouse', async () => {
  const owner = client(createApp(new Db(':memory:')));
  await owner('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' });
  await owner('POST', '/api/shops', { name: 'B' });
  const [a] = (await owner('GET', '/api/boot')).data.all_shops.map((s: any) => s.id);
  const product_id = (await owner('POST', '/api/products', { name: 'Cup', retail: 10 })).data.id;
  const stock = (await owner('POST', '/api/documents', { type: 'import', shop_id: a, items: [{ product_id, qty: 7 }] })).data.id;
  await owner('POST', `/api/documents/${stock}/finish`, {});
  assert.deepEqual((await owner('GET', '/api/stock')).data.map((r: any) => [r.name, r.shop, r.qty]), [['Cup', 'A', 7], ['Cup', 'B', 0]]);
});

test('order totals show what was ordered, what arrived and what is on the way', async () => {
  const owner = client(createApp(new Db(':memory:')));
  await owner('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' });
  const [shop_id] = (await owner('GET', '/api/boot')).data.all_shops.map((s: any) => s.id);
  const supplier_id = (await owner('POST', '/api/lists/suppliers', { name: 'Garmin' })).data.id;
  const product_id = (await owner('POST', '/api/products', { name: 'Watch', retail: 10 })).data.id;
  const order = async (qty: number) => (await owner('POST', '/api/documents', { type: 'order', shop_id, supplier_id, items: [{ product_id, qty }] })).data.id;
  const arrived = await order(10), waiting = await order(5);
  await order(99); // a draft
  for (const x of [arrived, waiting]) await owner('POST', `/api/documents/${x}/send`, {});
  await owner('POST', `/api/documents/${arrived}/finish`, { facts: { [product_id]: 8 } });
  const [row] = (await owner('GET', '/api/order-totals')).data;
  assert.deepEqual([row.supplier, row.ordered, row.received, row.coming], ['Garmin', 15, 8, 5]);
});

test('a cash day is opened and closed by a seller and signed for good by the owner only', async () => {
  const db = new Db(':memory:'), app = createApp(db), owner = client(app), seller = client(app);
  await owner('POST', '/api/setup', { company: 'T', shop: 'A', name: 'O', login: 'owner', password: 'test-password' });
  const boot = (await owner('GET', '/api/boot')).data, shop_id = boot.all_shops[0].id;
  const role_id = db.get("SELECT id FROM roles WHERE name='Cashier'")!.id;
  await owner('POST', '/api/users', { name: 'S', login: 'seller', password: 'test-password', role_id, shop_ids: [] });
  await seller('POST', '/api/login', { login: 'seller', password: 'test-password' });
  const day = (await seller('POST', '/api/cash-days', { shop_id, opening: 1000 })).data.id;
  assert.equal((await seller('POST', '/api/cash-days', { shop_id, opening: 1 })).status, 409);
  assert.equal((await owner('POST', `/api/cash-days/${day}/sign`, {})).status, 409, 'not closed yet');
  const product_id = (await owner('POST', '/api/products', { name: 'Service', type: 'service', retail: 500 })).data.id;
  const sale = await seller('POST', '/api/sales', { client_ref: 'r1', cashbox_id: boot.cashboxes[0].id, lines: [{ product_id, qty: 1 }], payments: [{ payment_type_id: boot.payment_types.find((p: any) => p.is_cash).id, amount: 500 }] });
  assert.equal(sale.status, 200);
  const card = boot.payment_types.find((p: any) => !p.is_cash);
  await seller('POST', '/api/sales', { client_ref: 'r2', cashbox_id: boot.cashboxes[0].id, lines: [{ product_id, qty: 1 }], payments: [{ payment_type_id: card.id, amount: 500 }] });
  assert.equal((await seller('POST', `/api/cash-days/${day}/close`, { closing: 1400 })).status, 200);
  const [row] = (await seller('GET', `/api/cash-days?shop=${shop_id}`)).data.rows;
  assert.deepEqual([row.opening, row.income, row.outgo, row.closing, row.difference], [1000, 500, 0, 1400, -100]);
  assert.deepEqual(row.takings.map((x: any) => x.amount), [500, 500], 'cards count as income, not as cash in the drawer');
  assert.equal((await seller('POST', `/api/cash-days/${day}/sign`, {})).status, 403);
  assert.equal((await owner('POST', `/api/cash-days/${day}/sign`, {})).status, 200);
  assert.equal((await seller('POST', `/api/cash-days/${day}/close`, { closing: 1500 })).status, 409);
  assert.equal((await owner('POST', `/api/cash-days/${day}/sign`, {})).status, 409);
  assert.throws(() => db.run('UPDATE cash_days SET closing=0 WHERE id=?', day), /signed/);
  assert.throws(() => db.run('DELETE FROM cash_days WHERE id=?', day), /signed/);
});
