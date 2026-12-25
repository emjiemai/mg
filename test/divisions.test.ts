import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db, now } from '../server/db.ts';
import { createDivisions } from '../server/divisions.ts';
import { createApp } from '../server/app.ts';
import { threeRoles } from '../server/core.ts';
import { Sap, SapClient } from '../server/sap.ts';
import { practiceSap } from '../server/sap-practice.ts';

const PASS = 'test-password';
function client(app: { request: any }) {
  let cookie = '';
  return async (method: string, path: string, body?: unknown, at?: string) => {
    const r = await app.request(`http://localhost${path}`, { method, headers: { host: 'localhost', cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(at ? { 'x-division': at } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: (await r.json()) as any };
  };
}
async function company() {
  const garmin = new Db(':memory:'), primus = new Db(':memory:'), app = createDivisions({ garmin, primus }), owner = client(app);
  assert.equal((await owner('POST', '/api/setup', { company: 'Garmin', shop: 'G', name: 'O', login: 'owner', password: PASS })).status, 200);
  const hire = async (at: string, role: string, login: string) => {
    const role_id = (await owner('GET', '/api/settings', undefined, at)).data.roles.find((r: any) => r.name === role).id;
    const r = await owner('POST', '/api/users', { name: login, login, password: PASS, role_id, shop_ids: [] }, at), c = client(app);
    return { r, c, signIn: () => c('POST', '/api/login', { login, password: PASS }) };
  };
  return { garmin, primus, app, owner, hire };
}

test('managers and sellers see only their own division; the owner sees both', async () => {
  const { owner, hire } = await company();
  for (const at of ['garmin', 'primus']) assert.equal((await owner('POST', '/api/products', { name: `${at} thing`, retail: 10 }, at)).status, 200);
  for (const at of ['garmin', 'primus']) assert.deepEqual((await owner('GET', '/api/catalog', undefined, at)).data.products.map((p: any) => p.name), [`${at} thing`]);
  for (const [at, other] of [['garmin', 'primus'], ['primus', 'garmin']] as const) for (const role of ['Manager', 'Seller']) {
    const p = await hire(at, role, `${at}-${role}`);
    assert.equal((await p.signIn()).status, 200);
    assert.deepEqual((await p.c('GET', '/api/state')).data.divisions, [at]);
    assert.deepEqual((await p.c('GET', '/api/catalog')).data.products.map((x: any) => x.name), [`${at} thing`]);
    for (const path of ['/api/boot', '/api/catalog', '/api/customers', '/api/sales', '/api/dashboard']) {
      assert.equal((await p.c('GET', path, undefined, other)).status, 403, path);
      assert.equal((await p.c('GET', `${path}?division=${other}`)).status, 403, path);
    }
    assert.equal((await p.c('POST', '/api/customers', { name: 'X' }, other)).status, 403);
    assert.equal((await p.c('GET', '/api/settings')).status, 403, 'settings stay with the owner');
    assert.equal((await p.c('GET', '/api/dashboard')).status, role === 'Manager' ? 200 : 403);
    assert.equal((await p.c('GET', '/api/stock')).status, role === 'Manager' ? 200 : 403);
  }
  assert.equal((await owner('GET', '/api/boot', undefined, 'nowhere')).status, 404);
});

test('a login is used once in both divisions', async () => {
  const { hire } = await company();
  assert.equal((await hire('garmin', 'Seller', 'ali')).r.status, 200);
  assert.equal((await hire('primus', 'Seller', 'ALI')).r.status, 409);
  assert.equal((await hire('primus', 'Seller', 'owner')).r.status, 409);
});

test('an owner has one account, whichever division it is changed in', async () => {
  const { app, primus, owner, hire } = await company();
  const second = await hire('primus', 'Owner', 'second');
  assert.equal(second.r.status, 200); assert.equal((await second.signIn()).status, 200);
  assert.deepEqual((await second.c('GET', '/api/state')).data.divisions, ['garmin', 'primus']);
  for (const at of ['garmin', 'primus']) assert.equal((await second.c('GET', '/api/settings', undefined, at)).status, 200);
  assert.equal((await second.c('POST', '/api/account/password', { current: PASS, password: 'another-password' }, 'primus')).status, 200);
  assert.equal((await client(app)('POST', '/api/login', { login: 'second', password: 'another-password' })).status, 200);
  const g = (await owner('GET', '/api/settings', undefined, 'garmin')).data, p = (await owner('GET', '/api/settings', undefined, 'primus')).data;
  const id = g.users.find((u: any) => u.login === 'second').id, role = (d: any, n: string) => d.roles.find((r: any) => r.name === n).id;
  const change = { id, name: 'second', login: 'second', shop_ids: [], active: 1 };
  assert.equal((await owner('POST', '/api/users', { ...change, role_id: role(p, 'Seller') }, 'primus')).status, 409);
  assert.equal((await owner('POST', '/api/users', { ...change, role_id: role(g, 'Seller') }, 'garmin')).status, 200);
  assert.deepEqual((await second.c('GET', '/api/state')).data.divisions, ['garmin']);
  assert.equal((await second.c('GET', '/api/boot', undefined, 'primus')).status, 403);
  assert.equal(primus.get('SELECT active FROM users WHERE id=?', id)!.active, 0);
  // A Primus seller who becomes an owner keeps the password.
  const up = await hire('primus', 'Seller', 'up'), uid = primus.get("SELECT id FROM users WHERE login='up'")!.id;
  await up.signIn();
  assert.equal((await owner('POST', '/api/users', { id: uid, name: 'up', login: 'up', shop_ids: [], active: 1, role_id: role(p, 'Owner') }, 'primus')).status, 200);
  assert.equal((await up.signIn()).status, 200);
  assert.deepEqual((await up.c('GET', '/api/state')).data.divisions, ['garmin', 'primus']);
  await owner('POST', '/api/logout', {}, 'primus');
  assert.equal((await owner('GET', '/api/boot')).status, 401);
});

test('an account can be switched off, and deleted only while no record names it', async () => {
  const { garmin, primus, owner, hire } = await company(), uid = (db: Db, login: string) => db.get('SELECT id FROM users WHERE login=?', login)?.id;
  const boss = uid(garmin, 'owner'), role = (db: Db, name: string) => db.get('SELECT id FROM roles WHERE name=?', name)!.id;
  // Switched off: signed out at once, and back again later.
  const a = await hire('garmin', 'Seller', 'anna'); await a.signIn();
  const row = { id: uid(garmin, 'anna'), name: 'anna', login: 'anna', role_id: role(garmin, 'Seller'), shop_ids: [] };
  assert.equal((await owner('POST', '/api/users', { ...row, active: 0 })).status, 200);
  assert.equal((await a.c('GET', '/api/boot')).status, 401); assert.equal((await a.signIn()).status, 401);
  assert.equal((await owner('POST', '/api/users', { ...row, active: 1 })).status, 200); assert.equal((await a.signIn()).status, 200);
  // Signing in is not work, so she can still be deleted, and the login is free again.
  assert.equal((await owner('DELETE', `/api/users/${row.id}`, {})).status, 200);
  assert.equal((await a.c('GET', '/api/boot')).status, 401); assert.equal(uid(garmin, 'anna'), undefined);
  assert.equal((await hire('primus', 'Seller', 'anna')).r.status, 200);
  assert.equal((await owner('DELETE', `/api/users/${uid(primus, 'anna')}`, {}, 'primus')).status, 200);
  // Someone named in a record stays.
  const b = await hire('garmin', 'Seller', 'bob'); await b.signIn();
  garmin.insert('customers', { id: 'c1', name: 'C', created_at: now() }); garmin.insert('customer_notes', { id: 'n1', customer_id: 'c1', text: 'x', user_id: uid(garmin, 'bob'), at: now() });
  assert.equal((await owner('DELETE', `/api/users/${uid(garmin, 'bob')}`, {})).status, 409); assert.ok(uid(garmin, 'bob'));
  // Not oneself, and not by a manager.
  assert.equal((await owner('DELETE', `/api/users/${boss}`, {})).status, 409);
  const m = await hire('garmin', 'Manager', 'mia'); await m.signIn();
  assert.equal((await m.c('DELETE', `/api/users/${uid(garmin, 'bob')}`, {})).status, 403);
  // An owner goes from both divisions, unless either of them has their records.
  await hire('garmin', 'Owner', 'second'); assert.ok(uid(primus, 'second'));
  primus.audit(uid(garmin, 'second'), 'user.save');
  assert.equal((await owner('DELETE', `/api/users/${uid(garmin, 'second')}`, {})).status, 409);
  await hire('garmin', 'Owner', 'third');
  assert.equal((await owner('DELETE', `/api/users/${uid(garmin, 'third')}`, {})).status, 200);
  assert.equal(uid(garmin, 'third'), undefined); assert.equal(uid(primus, 'third'), undefined);
});

test('data from before the split stays in Garmin, and old roles are tidied without giving anyone more', async () => {
  const garmin = new Db(':memory:'), old = client(createApp(garmin));
  await old('POST', '/api/setup', { company: 'G', shop: 'G', name: 'O', login: 'owner', password: PASS });
  await old('POST', '/api/products', { name: 'Watch', retail: 5 });
  garmin.run("DELETE FROM settings WHERE key='three_roles'"); garmin.run("UPDATE roles SET name='Cashier' WHERE name='Seller'");
  garmin.insert('roles', { id: 'keep', name: 'Storekeeper', permissions: '["stock.view"]' });
  garmin.insert('users', { id: 'k', name: 'K', login: 'k', pass: ':', role_id: 'keep', created_at: now() });
  threeRoles(garmin);
  assert.deepEqual(garmin.all('SELECT name FROM roles ORDER BY rowid').map((r) => r.name), ['Owner', 'Manager', 'Seller', 'Storekeeper']);
  garmin.run("UPDATE users SET role_id=(SELECT id FROM roles WHERE name='Seller') WHERE id='k'"); threeRoles(garmin);
  assert.equal(garmin.get("SELECT 1 FROM roles WHERE name='Storekeeper'"), undefined);
  const primus = new Db(':memory:'), owner = client(createDivisions({ garmin, primus }));
  assert.equal((await owner('POST', '/api/login', { login: 'owner', password: PASS })).status, 200);
  assert.equal((await owner('GET', '/api/catalog', undefined, 'garmin')).data.products.length, 1);
  assert.equal((await owner('GET', '/api/catalog', undefined, 'primus')).data.products.length, 0);
});

test('Primus money goes to its own SAP accounts, and cash to the seller who took it', async () => {
  const garmin = new Db(':memory:'), primus = new Db(':memory:'), fake = practiceSap();
  const sap = new Sap(primus, new SapClient({ url: 'http://sap.invalid', company: 'P', user: 'u', password: 'p' }, fake.http));
  const app = createDivisions({ garmin, primus }, { saps: { primus: sap } }), owner = client(app);
  await owner('POST', '/api/setup', { company: 'G', shop: 'G', name: 'O', login: 'owner', password: PASS });
  const accounts = (db: Db) => Object.fromEntries(db.all('SELECT name, sap_account FROM payment_types WHERE sap_account IS NOT NULL').map((p) => [p.name, p.sap_account]));
  assert.deepEqual(accounts(primus), { Uzcard: '57101', Click: '57155', Payme: '57106', 'Bank transfer': '51110' });
  assert.equal(accounts(garmin).Uzcard, '57221');
  const boot = (await owner('GET', '/api/boot', undefined, 'primus')).data, set = (await owner('GET', '/api/settings', undefined, 'primus')).data;
  const role_id = set.roles.find((r: any) => r.name === 'Seller').id, type = (n: string) => boot.payment_types.find((p: any) => p.name === n).id;
  primus.run("UPDATE shops SET sap_code='01'"); primus.setSetting('sap_on', '1'); primus.setSetting('sap_config', JSON.stringify({ walkin: 'RETAIL', pricelist: 1, vat: {}, accounts: {} }));
  const product_id = (await owner('POST', '/api/products', { name: 'Repair', type: 'service', retail: 100 }, 'primus')).data.id; primus.run("UPDATE products SET sap_code='R1'");
  const got = async (name: string, pay: string) => {
    const login = name.toLowerCase(), c = client(app);
    if (!primus.get('SELECT 1 FROM users WHERE login=?', login)) assert.equal((await owner('POST', '/api/users', { name, login, password: PASS, role_id, shop_ids: [] }, 'primus')).status, 200);
    await c('POST', '/api/login', { login, password: PASS });
    const r = await c('POST', '/api/sales', { client_ref: `${name}${pay}`, cashbox_id: boot.cashboxes[0].id, lines: [{ product_id, qty: 1 }], payments: [{ payment_type_id: type(pay), amount: 100 }] });
    assert.equal(r.status, 200, JSON.stringify(r.data)); await sap.drain();
    const api = (await c('GET', `/api/sales/${r.data.id}`)).data.payments[0].sap_account, last = fake.docs.IncomingPayments!.at(-1);
    return [api, r.data.sap.status === 'done' ? last!.CashAccount ?? last!.TransferAccount : r.data.sap.status];
  };
  assert.deepEqual(await got('Giyosiddin', 'Cash'), ['50110', '50110']); assert.deepEqual(await got('Giyosiddin', 'Cash 999'), ['50111', '50111']);
  assert.deepEqual(await got('Abdukarim', 'Cash'), ['50120', '50120']); assert.deepEqual(await got('Abdukarim', 'Cash 999'), ['50121', '50121']);
  assert.deepEqual(await got('Abdukarim', 'Click'), ['57155', '57155']);
  assert.deepEqual(await got('Giyosiddin', 'Bank transfer'), ['51110', 'skipped']);
  assert.deepEqual(await got('Somebody', 'Cash'), [null, 'failed'], 'never booked to another seller');
  const g = (await owner('GET', '/api/settings', undefined, 'primus')).data.users.find((u: any) => u.name === 'Giyosiddin');
  await owner('POST', '/api/users', { ...g, accounts: { ...g.accounts, [type('Cash')]: '50199' } }, 'primus');
  createDivisions({ garmin, primus });
  assert.equal(primus.get('SELECT account a FROM user_accounts WHERE user_id=? AND payment_type_id=?', g.id, type('Cash'))!.a, '50199', 'a restart keeps what was typed');
});

test('no address on the server gives a manager or seller anything of the other division', async () => {
  const { garmin, primus, app, owner, hire } = await company(), dbs = { garmin, primus }, ids: Record<string, Record<string, string>> = {};
  const people: Record<string, Awaited<ReturnType<typeof hire>>['c'][]> = {};
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0xff, 0xd9]).toString('base64');
  for (const at of ['garmin', 'primus'] as const) {
    const mark = `SECRET-${at}`, db = dbs[at], ok = async (path: string, body: unknown) => { const r = await owner('POST', path, body, at); assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.data)}`); return r.data.id as string; };
    const boot = (await owner('GET', '/api/boot', undefined, at)).data, shop = boot.shops[0].id, till = boot.cashboxes[0].id, cash = boot.payment_types[0].id;
    const shop2 = await ok('/api/shops', { name: `${mark} shop` });
    const product = await ok('/api/products', { name: `${mark} product`, retail: 100, supply: 50 }), supplier = await ok('/api/lists/suppliers', { name: `${mark} supplier` });
    const doc = await ok('/api/documents', { type: 'import', shop_id: shop, supplier_id: supplier, items: [{ product_id: product, qty: 9 }] }); await ok(`/api/documents/${doc}/finish`, {});
    const move = await ok('/api/documents', { type: 'transfer', shop_id: shop, to_shop_id: shop2, comment: mark, items: [{ product_id: product, qty: 1 }] }); await ok(`/api/documents/${move}/send`, {});
    const customer = await ok('/api/customers', { name: `${mark} customer`, phone: '+998901112233' }); await ok(`/api/customers/${customer}/notes`, { text: `${mark} note` });
    const file = await ok(`/api/customers/${customer}/files`, { name: `${mark}.jpg`, data: JPEG }), photo = await ok(`/api/products/${product}/photos`, { full: JPEG, thumb: JPEG });
    const sale = await ok('/api/sales', { client_ref: 's', cashbox_id: till, customer_id: customer, comment: mark, lines: [{ product_id: product, qty: 1 }], payments: [{ payment_type_id: cash, amount: 100 }] });
    const held = await ok('/api/held', { cashbox_id: till, shop_id: shop, comment: mark, cart: { lines: [{ product_id: product, qty: 1 }], comment: mark }, lines: [{ product_id: product, qty: 1 }] });
    ids[at] = { shop, till, product, doc, customer, file, photo, sale, held, supplier };
    people[at] = [];
    for (const role of ['Manager', 'Seller']) { const p = await hire(at, role, `${at}-${role}`); assert.equal((await p.signIn()).status, 200); people[at]!.push(p.c); }
  }
  // The real list of addresses, so one added later is tried too.
  const routes = createApp(new Db(':memory:')).routes.filter((r) => r.path.startsWith('/api/') && r.path !== '/api/*' && !/^\/api\/(state|setup|login|logout|account.*)$/.test(r.path));
  assert.ok(routes.length > 60);
  let tried = 0;
  const raw = async (c: any, method: string, path: string, at?: string) => { tried++; return c(method, path, method === 'GET' ? undefined : {}, at); };
  for (const [mine, other] of [['garmin', 'primus'], ['primus', 'garmin']] as const) {
    const before = dbs[other].all('SELECT COUNT(*) n FROM audit')[0]!.n, stock = JSON.stringify(dbs[other].all('SELECT * FROM stock')), foreign = Object.values(ids[other]!);
    for (const c of people[mine]!) for (const r of routes) {
      const paths = r.path.includes(':') ? foreign.map((x) => r.path.replace(':size', 'full').replace(':list', 'suppliers').replace(':action', 'cancel').replace(':name', 'transactions').replace(/:\w+/, x)) : [r.path];
      for (const path of [...new Set(paths)]) {
        const q = path.includes('?') ? '&' : '?';
        assert.equal((await raw(c, r.method, path, other)).status, 403, `${r.method} ${path} by header`);
        assert.equal((await raw(c, r.method, `${path}${q}division=${other}`)).status, 403, `${r.method} ${path} by address`);
        if (r.method !== 'GET') continue;
        // In their own division, with ids and shops of the other one.
        for (const own of [path, `${path}${q}shop=${ids[other]!.shop}`, `${path}${q}q=SECRET`]) {
          const a = await raw(c, 'GET', own).catch(() => null); // a photo is not JSON
          assert.ok(a, `${own} gave a file`);
          assert.ok(!JSON.stringify(a.data).includes(`SECRET-${other}`), `${own} shows ${other}`);
        }
      }
    }
    for (const c of people[mine]!) {
      const x = ids[other]!;
      assert.notEqual((await c('POST', '/api/sales', { client_ref: 'x', cashbox_id: x.till, lines: [{ product_id: x.product, qty: 1 }], payments: [] })).status, 200);
      assert.notEqual((await c('GET', `/api/sales/${x.sale}`)).status, 200); assert.notEqual((await c('GET', `/api/customers/${x.customer}`)).status, 200);
      assert.equal((await c('GET', '/api/customers')).data.length, 1);
    }
    assert.equal(dbs[other].all('SELECT COUNT(*) n FROM audit')[0]!.n, before); assert.equal(JSON.stringify(dbs[other].all('SELECT * FROM stock')), stock);
  }
  console.log(`tried ${tried} requests on ${routes.length} addresses`);
});
