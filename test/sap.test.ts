import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db } from '../server/db.ts';
import * as c from '../server/core.ts';
import { missingFields, Sap, SapClient } from '../server/sap.ts';
import { practiceMetadata, practiceSap } from '../server/sap-practice.ts';
import { createApp } from '../server/app.ts';
import { ALL_PERMISSIONS } from '../shared/permissions.ts';
import { localDay, REPORTS } from '../server/reports.ts';

const LOGIN = { url: 'http://sap.invalid', company: 'T', user: 'u', password: 'p' };
let n = 0;
function setup() {
  const db = new Db(':memory:'), uid = c.setup(db, { company: 'T', shop: 'A', name: 'O', login: 'o', password: 'test-password' });
  const u: c.User = { id: uid, name: 'O', login: 'o', permissions: [], shop_ids: [], is_owner: true };
  const s = db.get('SELECT id FROM shops')!.id, box = db.get('SELECT id FROM cashboxes')!.id, [cash, card] = db.all("SELECT id FROM payment_types WHERE name IN('Cash','Uzcard') ORDER BY sort").map((x) => x.id) as [string, string];
  db.update('shops', s, { sap_code: '01' }); db.update('cashboxes', box, { sap_account: 'CASH1' }); db.update('payment_types', card, { sap_account: 'CARD' });
  db.setSetting('vat', '12'); db.setSetting('sap_on', '1');
  db.setSetting('sap_config', JSON.stringify({ walkin: 'RETAIL', pricelist: 1, vat: { 12: 'S12' }, accounts: { cashback: 'BONUS', gift: 'GIFT', clearing: 'CLEAR', collection: 'BANK', shift: 'DIFF', stock: 'STOCK' } }));
  const add = (name: string, retail: number, code: string | null, qty = 10) => { const p = c.saveProduct(db, u, { name, retail, supply: 400 }); if (code) db.update('products', p, { sap_code: code }); c.advanceDocument(db, u, c.saveDocument(db, u, { type: 'import', shop_id: s, items: [{ product_id: p, qty, supply: 400 }] }), 'finish'); return p; };
  c.startShift(db, u, { cashbox_id: box, opening: 0 });
  const fake = practiceSap(), sap = new Sap(db, new SapClient(LOGIN, fake.http));
  const sell = (d: Partial<c.SaleIn>) => c.createSale(db, u, { client_ref: `r${++n}`, cashbox_id: box, lines: [], payments: [], ...d } as c.SaleIn);
  const send = async () => { db.run("UPDATE sap_queue SET next_at=NULL"); await sap.drain(); };
  return { db, u, s, box, cash, card, add, fake, sap, sell, send, state: () => db.all('SELECT status, error FROM sap_queue ORDER BY id'), items: (o: string) => db.all("SELECT id FROM order_items WHERE order_id=? AND kind='sale' ORDER BY rowid", o).map((x) => x.id as string) };
}
const allDone = (x: ReturnType<typeof setup>) => assert.deepEqual(x.state().filter((r) => r.status !== 'done'), []);
const open = (l: any[]) => l.map((d) => d.open);

test('a mixed-payment sale becomes one paid invoice with VAT', async () => {
  const x = setup(), p = x.add('Shirt', 1120, 'S1');
  const o = x.sell({ lines: [{ product_id: p, qty: 3 }], payments: [{ payment_type_id: x.cash, amount: 3000 }, { payment_type_id: x.card, amount: 360 }] });
  assert.equal(x.db.get('SELECT vat FROM order_items WHERE order_id=?', o.id)!.vat, 360);
  await x.send(); allDone(x);
  const [inv] = x.fake.docs.Invoices!;
  assert.equal(x.db.get("SELECT sap_num FROM sap_queue WHERE kind='sale'")!.sap_num, String(inv!.DocNum));
  assert.deepEqual([inv!.CardCode, inv!.DocTotal, inv!.open, inv!.DocumentLines], ['RETAIL', 3360, 0, [{ ItemCode: 'S1', Quantity: 3, WarehouseCode: '01', PriceAfterVAT: 1120, VatGroup: 'S12' }]]);
  assert.deepEqual(x.fake.docs.IncomingPayments!.map((d) => d.CashAccount ? [d.CashAccount, d.CashSum] : [d.TransferAccount, d.TransferSum]), [['CASH1', 3000], ['CARD', 360]]);
  assert.equal(x.fake.docs.InventoryGenEntries!.length, 1);
});
test('SAP away, a lost answer and an ended session never lose or double a sale', async () => {
  const x = setup(), p = x.add('Shirt', 1000, 'S1'); await x.send();
  x.fake.down = true;
  x.sell({ lines: [{ product_id: p, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: 1000 }] });
  await x.send(); assert.equal(x.state().at(-1)!.status, 'waiting');
  x.fake.down = false; x.fake.loseAnswer = true; // SAP saves the invoice, but the answer never arrives
  await x.send(); assert.equal(x.state().at(-1)!.status, 'waiting');
  x.fake.expire();
  await Promise.all([x.send(), x.send()]); allDone(x);
  assert.deepEqual([x.fake.docs.Invoices!.length, x.fake.docs.IncomingPayments!.length, open(x.fake.docs.Invoices!)], [1, 1, [0]]);
});
test('paying again and again for one receipt gives SAP one invoice and one payment', async () => {
  const x = setup(), p = x.add('Shirt', 1000, 'S1'), pay = { client_ref: 'same', lines: [{ product_id: p, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: 1000 }] };
  const first = x.sell(pay); x.sell(pay); await x.send(); const last = x.sell(pay); await x.send(); allDone(x);
  assert.equal(last.id, first.id);
  assert.equal(x.db.get("SELECT COUNT(*) n FROM sap_queue WHERE kind='sale'")!.n, 1);
  assert.deepEqual([x.fake.docs.Invoices!.length, x.fake.docs.IncomingPayments!.length], [1, 1]);
  assert.equal(c.stockQty(x.db, p, x.s), 9);
});
test('the answer to a sale says whether SAP has it', async () => {
  const x = setup(), good = x.add('Shirt', 1000, 'S1'), bare = x.add('No code', 1000, null);
  const app = createApp(x.db, { sap: x.sap }), call = async (path: string, body: unknown, cookie = '') => app.request(`http://localhost${path}`, { method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  const cookie = (await call('/api/login', { login: 'o', password: 'test-password' })).headers.get('set-cookie')!.split(';')[0]!;
  const sell = async (product_id: string) => ((await (await call('/api/sales', { client_ref: `a${++n}`, cashbox_id: x.box, lines: [{ product_id, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: 1000 }] }, cookie)).json()) as any).sap;
  assert.equal((await sell(good)).status, 'done');
  assert.deepEqual(await sell(bare), { status: 'failed', error: 'No SAP code for product: No code' });
  x.fake.down = true; assert.equal((await sell(good)).status, 'waiting'); x.fake.down = false;
  x.db.setSetting('sap_on', '0'); assert.equal(await sell(good), null);
});
test('a wrong sale is cancelled with a reason, never deleted, and everything goes back', async () => {
  const x = setup(), p = x.add('Shirt', 1000, 'S1'), qty = () => x.db.get('SELECT qty FROM stock WHERE product_id=?', p)!.qty, money = () => x.db.all('SELECT payment_type_id t, SUM(amount) a FROM cash_ops GROUP BY 1 HAVING a<>0');
  const o = x.sell({ lines: [{ product_id: p, qty: 3 }], payments: [{ payment_type_id: x.cash, amount: 1000 }, { payment_type_id: x.card, amount: 2000 }] });
  await x.send(); assert.equal(qty(), 7);
  assert.throws(() => c.voidSale(x.db, x.u, o.id, { reason: '  ' }), /Write the reason/);
  assert.throws(() => c.voidSale(x.db, { ...x.u, is_owner: false, permissions: ALL_PERMISSIONS, shop_ids: [x.s] }, o.id, { reason: 'no right' }), /Only the owner/);
  assert.equal(qty(), 7);
  const back = c.voidSale(x.db, x.u, o.id, { reason: ' Wrong product ' });
  assert.equal(qty(), 10); assert.deepEqual(money(), []);
  const row = x.db.get('SELECT * FROM orders WHERE id=?', o.id)!;
  assert.deepEqual([row.void_reason, row.void_by, row.void_order, row.total], ['Wrong product', x.u.id, back.id, 3000]); assert.ok(row.void_at);
  await x.send(); allDone(x); assert.equal(x.fake.docs.CreditNotes!.length, 1); assert.equal(x.fake.docs.VendorPayments!.length, 2);
  assert.throws(() => c.voidSale(x.db, x.u, o.id, { reason: 'again' }), /already cancelled/);
  assert.throws(() => c.voidSale(x.db, x.u, back.id, { reason: 'a return' }), /Only a sale/);
  assert.throws(() => x.sell({ comment: 'Too small', returns: [{ item_id: x.items(o.id)[0]!, qty: 1 }] }), /more than was sold/);
  for (const sql of ['DELETE FROM orders', 'DELETE FROM order_items', 'DELETE FROM cash_ops']) assert.throws(() => x.db.run(sql), /cannot be deleted/);
  assert.throws(() => x.db.run("UPDATE orders SET void_reason='other' WHERE id=?", o.id), /already cancelled/);
  const day = localDay(), sum = REPORTS.summary!.run(x.db, { from: day, to: day, shops: [x.s], group: 'day' }).totals!;
  assert.deepEqual([sum.net, sum.receipts], [0, 0]);
  // On credit and partly repaid, or partly returned.
  const cu = c.saveCustomer(x.db, x.u, { name: 'Ali', phone: '+998901112233' });
  const debt = x.sell({ customer_id: cu, lines: [{ product_id: p, qty: 2 }], payments: [{ payment_type_id: x.card, amount: 500 }], debt: { amount: 1500 } });
  c.voidSale(x.db, x.u, debt.id, { reason: 'Wrong customer' });
  assert.equal(qty(), 10); assert.deepEqual(money(), []); assert.equal(x.db.get('SELECT amount-paid-cancelled a FROM debts WHERE order_id=?', debt.id)!.a, 0);
  const part = x.sell({ lines: [{ product_id: p, qty: 2 }], payments: [{ payment_type_id: x.cash, amount: 2000 }] });
  x.sell({ comment: 'Too small', returns: [{ item_id: x.items(part.id)[0]!, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: -1000 }] });
  assert.throws(() => c.voidSale(x.db, x.u, part.id, { reason: 'late' }), /already returned/);
});
test('every payment type goes to the SAP account the company gave', async () => {
  const x = setup(), p = x.add('Watch', 8000, 'S1'), want: Record<string, string> = { Uzcard: '57221', Visa: '57223', Mastercard: '57204', Unionpay: '57209', Click: '57225', Payme: '57206', Paynet: '57208', 'Uzum pay': '57227' };
  x.db.update('payment_types', x.card, { sap_account: want.Uzcard }); // setup() gives the first card a test account
  const types = x.db.all('SELECT id, name, sap_account FROM payment_types').filter((t) => want[t.name]);
  assert.deepEqual(Object.fromEntries(types.map((t) => [t.name, t.sap_account])), want);
  const o = x.sell({ lines: [{ product_id: p, qty: 1 }], payments: types.map((t, i) => ({ payment_type_id: t.id, amount: 965 + i * 10 })) }); // 7720 + 280
  await x.send(); allDone(x);
  assert.deepEqual(Object.fromEntries(x.fake.docs.IncomingPayments!.map((d) => [d.TransferAccount, d.TransferSum])), Object.fromEntries(types.map((t, i) => [want[t.name], 965 + i * 10])));
  c.voidSale(x.db, x.u, o.id, { reason: 'test' }); await x.send(); allDone(x);
  assert.deepEqual(x.fake.docs.VendorPayments!.map((d) => d.TransferAccount).sort(), Object.values(want).sort());
});
test('a return or an exchange needs a comment from the seller', () => {
  const x = setup(), p = x.add('Shirt', 1000, 'S1'), o = x.sell({ lines: [{ product_id: p, qty: 2 }], payments: [{ payment_type_id: x.cash, amount: 2000 }] }), item_id = x.items(o.id)[0]!, back = { returns: [{ item_id, qty: 1 }] };
  for (const comment of [undefined, '', '  ']) for (const more of [{ payments: [{ payment_type_id: x.cash, amount: -1000 }] }, { lines: [{ product_id: p, qty: 1 }] }]) assert.throws(() => x.sell({ ...back, ...more, comment }), /Write why/);
  const r = x.sell({ ...back, comment: 'Broken', payments: [{ payment_type_id: x.cash, amount: -1000 }] });
  assert.equal(x.db.get('SELECT comment FROM orders WHERE id=?', r.id)!.comment, 'Broken');
});
test('nothing paid by bank transfer goes to SAP, nor what follows from it', async () => {
  const x = setup(), db = x.db, p = x.add('Watch', 1000, 'S1'), bank = db.get("SELECT id FROM payment_types WHERE name='Bank transfer'")!.id;
  await x.send(); const before = JSON.stringify(x.fake.docs), rows = () => db.all('SELECT kind, status FROM sap_queue ORDER BY id').slice(1).map((r) => `${r.kind} ${r.status}`);
  const a = x.sell({ lines: [{ product_id: p, qty: 2 }], payments: [{ payment_type_id: bank, amount: 2000 }] });
  x.sell({ returns: [{ item_id: x.items(a.id)[0]!, qty: 1 }], comment: 'Broken', payments: [{ payment_type_id: x.cash, amount: -1000 }] });
  const b = x.sell({ lines: [{ product_id: p, qty: 1 }], payments: [{ payment_type_id: bank, amount: 400 }, { payment_type_id: x.cash, amount: 600 }] });
  c.voidSale(db, x.u, b.id, { reason: 'Mistake' });
  const cu = c.saveCustomer(db, x.u, { name: 'Ali', phone: '+998901112233' }), o = x.sell({ customer_id: cu, lines: [{ product_id: p, qty: 1 }], payments: [{ payment_type_id: bank, amount: 500 }], debt: { amount: 500 } });
  c.repayDebt(db, x.u, { debt_id: db.get('SELECT id FROM debts WHERE order_id=?', o.id)!.id, cashbox_id: x.box, payment_type_id: x.cash, amount: 500 });
  c.moneyOperation(db, x.u, { kind: 'transfer', cashbox_id: x.box, to_cashbox_id: x.box, payment_type_id: x.cash, to_payment_type_id: bank, amount: 100 });
  await x.send();
  assert.deepEqual(rows(), ['sale skipped', 'sale skipped', 'sale skipped', 'sale skipped', 'sale skipped', 'repay skipped', 'cash skipped']); assert.equal(JSON.stringify(x.fake.docs), before);
  const app = createApp(db, { sap: x.sap }), call = async (method: string, path: string, body?: unknown, cookie = '') => app.request(`http://localhost${path}`, { method, headers: { host: 'localhost', 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const cookie = (await call('POST', '/api/login', { login: 'o', password: 'test-password' })).headers.get('set-cookie')!.split(';')[0]!;
  const cash = x.sell({ lines: [{ product_id: p, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: 1000 }] }), list = (await (await call('GET', '/api/sales', undefined, cookie)).json()) as any[];
  assert.deepEqual(list.filter((s) => !s.sap_by_hand).map((s) => s.id), [cash.id]);
  assert.equal(((await (await call('GET', `/api/sales/${a.id}`, undefined, cookie)).json()) as any).sap_by_hand, 1);
  await x.send(); assert.equal(x.fake.docs.Invoices!.length, 1);
});
test('cash and Cash 999 go to the accounts of their own branch', async () => {
  const x = setup(), db = x.db, p = x.add('Watch', 1000, 'S1'), nine = db.get("SELECT id, is_cash FROM payment_types WHERE name='Cash 999'")!; assert.equal(nine.is_cash, 1);
  const names: Record<string, string> = {};
  for (const [name, code] of [['Abay', '02'], ['Minor', '03']] as const) {
    const s = c.createShop(db, { name }), box = db.get('SELECT id FROM cashboxes WHERE shop_id=?', s)!.id; db.update('shops', s, { sap_code: code }); names[name] = box;
    c.advanceDocument(db, x.u, c.saveDocument(db, x.u, { type: 'import', shop_id: s, items: [{ product_id: p, qty: 5, supply: 400 }] }), 'finish');
    x.sell({ cashbox_id: box, lines: [{ product_id: p, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: name === 'Abay' ? 600 : 700 }, { payment_type_id: nine.id, amount: name === 'Abay' ? 400 : 300 }] });
  }
  await x.send(); allDone(x);
  assert.deepEqual(x.fake.docs.IncomingPayments!.map((d) => [d.CashAccount, d.CashSum]), [['50210', 600], ['50211', 400], ['50220', 700], ['50221', 300]]);
  const shop = db.get('SELECT shop_id FROM cashboxes WHERE id=?', names.Abay)!.shop_id, all = c.cashFlow(db, shop, '2000', '3000');
  assert.equal(all.income, 1000);
  // A till's own account is for ordinary cash. Cash 999 without a branch account waits instead of going there.
  x.sell({ lines: [{ product_id: p, qty: 1 }], payments: [{ payment_type_id: nine.id, amount: 1000 }] }); await x.send();
  assert.deepEqual({ ...x.state().at(-1) }, { status: 'failed', error: 'No SAP code for payment type: Cash 999' });
});
test('an older shop gets the payment types once, and later changes stay', () => {
  const x = setup(), db = x.db;
  db.run("DELETE FROM payment_types WHERE name NOT IN('Cash','Uzcard','Humo','Click','Payme')"); db.run('UPDATE payment_types SET sap_account=NULL'); db.run("DELETE FROM settings WHERE key='company_payments'");
  for (const name of ['Abay', 'Minor']) c.createShop(db, { name });
  db.run('DELETE FROM shop_accounts'); c.companyPayments(db);
  const branch = () => db.all('SELECT s.name || \' \' || p.name || \' \' || a.account x FROM shop_accounts a JOIN shops s ON s.id=a.shop_id JOIN payment_types p ON p.id=a.payment_type_id ORDER BY a.account').map((r) => r.x);
  assert.deepEqual(branch(), ['Abay Cash 50210', 'Abay Cash 999 50211', 'Minor Cash 50220', 'Minor Cash 999 50221']);
  assert.deepEqual(db.all('SELECT name, sap_account FROM payment_types ORDER BY sort').map((t) => [t.name, t.sap_account ?? undefined]), [...c.PAYMENTS.map(([n, a]) => [n, a]), ['Bank transfer', undefined]]);
  assert.equal(db.get("SELECT id FROM payment_types WHERE name='Uzcard'")!.id, x.card);
  db.run("UPDATE payment_types SET sap_account='1' WHERE name='Visa'"); db.run("DELETE FROM payment_types WHERE name='Paynet'"); c.companyPayments(db);
  assert.equal(db.get("SELECT sap_account a FROM payment_types WHERE name='Visa'")!.a, '1'); assert.equal(db.get("SELECT 1 FROM payment_types WHERE name='Paynet'"), undefined);
  // The live shop already had the others, and what was changed there stays.
  db.run("DELETE FROM payment_types WHERE name='Bank transfer'"); db.setSetting('company_payments', '2'); c.companyPayments(db); c.companyPayments(db);
  assert.equal(db.get("SELECT COUNT(*) n FROM payment_types WHERE name='Bank transfer' AND manual=1")!.n, 1);
  assert.equal(db.get("SELECT sap_account a FROM payment_types WHERE name='Visa'")!.a, '1'); assert.equal(db.get("SELECT 1 FROM payment_types WHERE name='Paynet'"), undefined);
});
test('credit sale, repayment and return: SAP is left with the same debt', async () => {
  const x = setup(), p = x.add('Coat', 1000, 'S1'), who = c.saveCustomer(x.db, x.u, { name: 'Ann', phone: '+998901112233' });
  const o = x.sell({ customer_id: who, lines: [{ product_id: p, qty: 3 }], payments: [{ payment_type_id: x.cash, amount: 500 }], debt: { amount: 2500, due_date: '2030-01-01' } });
  c.repayAll(x.db, x.u, { customer_id: who, cashbox_id: x.box, payment_type_id: x.cash, amount: 700 });
  x.sell({ comment: 'Too small', returns: [{ item_id: x.items(o.id)[0]!, qty: 1 }] });
  await x.send(); allDone(x);
  const inv = x.fake.docs.Invoices![0]!, crn = x.fake.docs.CreditNotes![0]!, left = x.db.get('SELECT amount-paid-cancelled l FROM debts')!.l;
  assert.equal(inv.CardCode, x.db.get('SELECT sap_code FROM customers')!.sap_code); assert.equal(crn.CardCode, inv.CardCode); assert.equal(x.fake.docs.BusinessPartners!.length, 1);
  assert.equal(inv.open - crn.open, left); assert.equal(left, 800);
});
test('an exchange, up or down, leaves nothing open and moves only the difference', async () => {
  for (const [price, qty] of [[1500, 500], [600, -400]] as const) {
    const x = setup(), a = x.add('A', 1000, 'S1'), b = x.add('B', price, 'S2');
    const o = x.sell({ lines: [{ product_id: a, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: 1000 }] });
    x.sell({ lines: [{ product_id: b, qty: 1 }], comment: 'Too small', returns: [{ item_id: x.items(o.id)[0]!, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: qty }] });
    await x.send(); allDone(x);
    const { Invoices: i, CreditNotes: r, IncomingPayments: ip, VendorPayments: vp } = x.fake.docs, sum = (l: any[], k: string, f: string) => l.filter((d) => d[k] === f).reduce((s, d) => s + (d.CashSum ?? d.TransferSum), 0);
    assert.deepEqual([...open(i!), ...open(r!)], [0, 0, 0]);
    assert.equal(sum(ip!, 'CashAccount', 'CASH1') - sum(vp!, 'CashAccount', 'CASH1'), 1000 + qty);
    assert.equal(sum(ip!, 'TransferAccount', 'CLEAR') - sum(vp!, 'TransferAccount', 'CLEAR'), 0);
  }
});
test('cashback and gift cards settle the invoice through their own accounts', async () => {
  const x = setup(), p = x.add('A', 1000, 'S1'), who = c.saveCustomer(x.db, x.u, { name: 'Ann' });
  x.db.update('customers', who, { cashback: 300 }); x.db.insert('gift_cards', { id: 'g', code: 'G1', amount: 200, balance: 200, created_at: '' });
  c.sellGiftCard(x.db, x.u, { code: 'G1', cashbox_id: x.box, payment_type_id: x.card });
  const o = x.sell({ customer_id: who, lines: [{ product_id: p, qty: 1 }], cashback: 300, gift: { code: 'G1', amount: 200 }, payments: [{ payment_type_id: x.card, amount: 500 }] });
  x.sell({ comment: 'Too small', returns: [{ item_id: x.items(o.id)[0]!, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: -700 }] });
  await x.send(); allDone(x);
  assert.deepEqual(x.fake.docs.IncomingPayments!.map((d) => [d.TransferAccount, d.TransferSum]), [['BONUS', 300], ['GIFT', 200], ['CARD', 500]]);
  assert.deepEqual(x.fake.docs.VendorPayments!.map((d) => [d.TransferAccount ?? d.CashAccount, d.TransferSum ?? d.CashSum]), [['BONUS', 300], ['CASH1', 700]]);
  assert.deepEqual(x.fake.docs.JournalEntries![0]!.JournalEntryLines, [{ AccountCode: 'CARD', Debit: 200, Credit: 0 }, { AccountCode: 'GIFT', Debit: 0, Credit: 200 }]);
  assert.deepEqual([...open(x.fake.docs.Invoices!), ...open(x.fake.docs.CreditNotes!)], [0, 0]);
});
test('stock documents, money and shift differences', async () => {
  const x = setup(), p = x.add('A', 1000, 'S1'), b = c.createShop(x.db, { name: 'B' }); x.db.update('shops', b, { sap_code: '02' });
  x.db.insert('suppliers', { id: 'v', name: 'V', sap_code: 'V1' });
  const doc = (d: any, facts?: any) => { const id = c.saveDocument(x.db, x.u, { shop_id: x.s, ...d }); if (['order', 'transfer'].includes(d.type)) c.advanceDocument(x.db, x.u, id, 'send'); c.advanceDocument(x.db, x.u, id, 'finish', facts); };
  doc({ type: 'order', supplier_id: 'v', items: [{ product_id: p, qty: 5, supply: 300 }] }, { [p]: 4 });
  doc({ type: 'order_return', supplier_id: 'v', items: [{ product_id: p, qty: 1, supply: 300 }] });
  doc({ type: 'transfer', to_shop_id: b, items: [{ product_id: p, qty: 3 }] }, { [p]: 2 });
  doc({ type: 'writeoff', reason: 'x', items: [{ product_id: p, qty: 1 }] });
  doc({ type: 'stocktaking', items: [{ product_id: p, fact_qty: 12 }] }); // 10+4-1-2-1 = 10 expected
  const cat = x.db.get("SELECT id FROM fin_categories WHERE name='Rent'")!.id; x.db.update('fin_categories', cat, { sap_account: 'RENT' });
  const pay = (d: any) => c.moneyOperation(x.db, x.u, { cashbox_id: x.box, payment_type_id: x.card, amount: 50, ...d });
  pay({ kind: 'expense', category_id: cat }); pay({ kind: 'supplier_pay', supplier_id: 'v' }); pay({ kind: 'transfer', to_cashbox_id: x.box, to_payment_type_id: x.cash }); pay({ kind: 'collection', payment_type_id: x.cash });
  c.endShift(x.db, x.u, { cashbox_id: x.box, counted: 30 });
  await x.send(); allDone(x);
  const d = x.fake.docs, q = (k: string) => d[k]!.map((o) => (o.DocumentLines ?? o.StockTransferLines)[0].Quantity);
  assert.deepEqual([q('PurchaseDeliveryNotes'), q('PurchaseReturns'), q('StockTransfers'), q('InventoryGenExits'), q('InventoryGenEntries')], [[4], [1], [2], [1], [10, 2]]);
  assert.equal(x.fake.docs.VendorPayments![0]!.CardCode, 'V1');
  assert.deepEqual(d.JournalEntries!.map((j) => j.JournalEntryLines.map((l: any) => l.AccountCode)), [['RENT', 'CARD'], ['CASH1', 'CARD'], ['BANK', 'CASH1'], ['CASH1', 'DIFF']]);
});
test('a missing code or different VAT stops only that record, before or after SAP, and can be sent again', async () => {
  const x = setup(), a = x.add('A', 1000, 'S1'), b = x.add('No code', 1000, null); await x.send();
  for (const p of [b, a]) x.sell({ lines: [{ product_id: p, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: 1000 }] });
  await x.send();
  assert.deepEqual(x.state().slice(1).map((r) => r.status), ['failed', 'failed', 'done']); assert.match(x.state()[2]!.error, /No SAP code for product: No code/); assert.equal(x.fake.docs.Invoices!.length, 1);
  x.db.update('products', b, { sap_code: 'S2' }); x.db.run("UPDATE sap_queue SET status='waiting'  WHERE status='failed'"); await x.send(); allDone(x);
  assert.equal(x.fake.docs.Invoices!.length, 2);
  x.fake.vatError = 120; x.sell({ lines: [{ product_id: a, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: 1000 }] }); await x.send();
  assert.match(x.state().at(-1)!.error, /SAP counted 1120 instead of 1000/);
});
test('products and prices come from SAP, and stock is compared', async () => {
  const x = setup(), a = x.add('Old name', 1000, null), code = x.db.get('SELECT barcode FROM products WHERE id=?', a)!.barcode;
  const price = (Price: number) => [{ PriceList: 1, Price }], at = (InStock: number) => [{ WarehouseCode: '01', InStock }];
  x.fake.items.push({ ItemCode: 'S1', ItemName: 'New name', BarCode: code, Valid: 'tYES', ItemPrices: price(1200), ItemWarehouseInfoCollection: at(7) }, { ItemCode: 'S2', ItemName: 'Fresh', BarCode: null, Valid: 'tYES', ItemPrices: price(500), ItemWarehouseInfoCollection: at(0) }, { ItemCode: 'S3', ItemName: 'No price', Valid: 'tYES', ItemPrices: price(0) });
  for (let i = 0; i < 230; i++) x.fake.items.push({ ItemCode: `P${i}`, ItemName: `P ${i}`, Valid: 'tYES', ItemPrices: price(10) });
  assert.deepEqual(await x.sap.pull(x.u), { created: 231, linked: 1, prices: 1, archived: 0, skipped: 1, total: 233 });
  assert.deepEqual([x.db.get('SELECT name FROM products WHERE id=?', a)!.name, x.db.get('SELECT retail FROM prices WHERE product_id=?', a)!.retail, x.db.get('SELECT supply FROM prices WHERE product_id=?', a)!.supply], ['New name', 1200, 400]);
  assert.equal((await x.sap.pull(x.u)).created, 0);
  assert.deepEqual((await x.sap.compare()).rows.map((r) => [r.item, r.mg, r.sap]), [['S1', 10, 7]]);
});
test('the field check, switching off, and who may use the SAP page', async () => {
  assert.deepEqual(missingFields(practiceMetadata), []); assert.deepEqual(missingFields(practiceMetadata.replace('Name="PriceAfterVAT"', 'Name="Other"')), ['DocumentLine.PriceAfterVAT']);
  const x = setup(), p = x.add('A', 1000, 'S1'); x.db.setSetting('sap_on', '0'); const before = x.state().length;
  x.sell({ lines: [{ product_id: p, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: 1000 }] }); assert.equal(x.state().length, before);
  const app = createApp(x.db, { sap: x.sap }), ask = async (login: string, path: string, method = 'GET') => {
    const h = { host: 'localhost', 'content-type': 'application/json' }, r = await app.request('http://localhost/api/login', { method: 'POST', headers: h, body: JSON.stringify({ login, password: 'test-password' }) });
    return (await app.request(`http://localhost/api${path}`, { method, headers: { ...h, cookie: r.headers.get('set-cookie')!.split(';')[0]! }, ...(method === 'POST' ? { body: '{}' } : {}) })).status;
  };
  x.db.insert('users', { id: 'm', name: 'M', login: 'm', pass: x.db.get('SELECT pass FROM users')!.pass, role_id: x.db.get("SELECT id FROM roles WHERE name='Manager'")!.id, created_at: '' });
  assert.deepEqual([await ask('o', '/sap'), await ask('m', '/sap'), await ask('m', '/sap/pull', 'POST'), await ask('o', '/sap/check', 'POST')], [200, 403, 403, 200]);
});
test('a file from the first version gets the new columns and keeps its data', () => {
  const file = join(tmpdir(), `mg-old-${process.pid}.db`);
  try {
    const old = new DatabaseSync(file); old.exec("CREATE TABLE shops(id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT DEFAULT '', phone TEXT DEFAULT '', area REAL DEFAULT 0, active INTEGER DEFAULT 1); INSERT INTO shops(id,name) VALUES('1','Old')"); old.close();
    for (let i = 0; i < 2; i++) { const db = new Db(file); assert.deepEqual([db.get('SELECT name, sap_code FROM shops')!.name, db.get('SELECT sap_code FROM shops')!.sap_code], ['Old', null]); db.raw.close(); }
  } finally { for (const e of ['', '-wal', '-shm']) rmSync(file + e, { force: true }); }
});

test('serial and batch numbers reach SAP on every kind of line', async () => {
  const x = setup(), make = (series: number, code: string, lots: c.Lot[], qty: number) => {
    const p = c.saveProduct(x.db, x.u, { name: code, retail: 1000, supply: 400, series }); x.db.update('products', p, { sap_code: code });
    c.advanceDocument(x.db, x.u, c.saveDocument(x.db, x.u, { type: 'import', shop_id: x.s, items: [{ product_id: p, qty, supply: 400, lots }] }), 'finish'); return p;
  };
  const s = make(1, 'S1', [{ code: 'A', qty: 1 }, { code: 'B', qty: 1 }], 2), b = make(2, 'B1', [{ code: 'L1', qty: 5 }], 5);
  const o = x.sell({ lines: [{ product_id: s, qty: 1, lots: [{ code: 'B', qty: 1 }] }, { product_id: b, qty: 2, lots: [{ code: 'L1', qty: 2 }] }], payments: [{ payment_type_id: x.cash, amount: 3000 }] });
  x.sell({ comment: 'x', returns: [{ item_id: x.items(o.id)[1]!, qty: 1 }], payments: [{ payment_type_id: x.cash, amount: -1000 }] });
  c.advanceDocument(x.db, x.u, c.saveDocument(x.db, x.u, { type: 'stocktaking', shop_id: x.s, items: [{ product_id: s, fact_qty: 0 }, { product_id: b, fact_qty: 3, fact_lots: [{ code: 'L1', qty: 3 }] }] }), 'finish');
  await x.send(); allDone(x);
  const nums = (k: string) => x.fake.docs[k]!.flatMap((d) => d.DocumentLines.map((l: any) => l.SerialNumbers ?? l.BatchNumbers));
  const S = (v: string) => ({ InternalSerialNumber: v, Quantity: 1 }), B = (Quantity: number) => ({ BatchNumber: 'L1', Quantity });
  assert.deepEqual(nums('InventoryGenEntries'), [[S('A'), S('B')], [B(5)]]);
  const own = (v: string) => ({ InternalSerialNumber: v, SystemSerialNumber: x.fake.numbers.find((y) => y.DistNumber === v)!.SysNumber, Quantity: 1 });
  assert.deepEqual(nums('Invoices'), [[own('B')], [B(2)]]);
  assert.deepEqual(nums('CreditNotes'), [[B(1)]]);
  assert.deepEqual(nums('InventoryGenExits'), [[own('A')], [B(1)]]);
  assert.deepEqual(x.fake.numbers.filter((y) => y.Quantity).map((y) => [y.DistNumber, y.Quantity]), [['L1', 3]]);
});
test('numbers come from SAP, and nothing sold but not yet sent comes back', async () => {
  const x = setup(), s = x.add('Watch', 1000, 'S1', 2), b = x.add('Soap', 1000, 'B1', 1), plain = x.add('Plain', 1000, 'P1', 4); await x.send(); allDone(x);
  const lots = (p: string) => c.stockLots(x.db, p, x.s).map((l) => `${l.code}:${l.qty}`).join(' '), pay = (amount: number, payment_type_id = x.cash) => [{ payment_type_id, amount }];
  const item = (ItemCode: string, a: string, z: string) => ({ ItemCode, ItemName: ItemCode, Valid: 'tYES', ItemPrices: [], ManageSerialNumbers: a, ManageBatchNumbers: z });
  x.fake.items.push(item('S1', 'tYES', 'tNO'), item('B1', 'tNO', 'tYES'), item('P1', 'tNO', 'tNO'));
  const put = (serial: boolean, ItemCode: string, DistNumber: string, SysNumber: number, Quantity = 1, WhsCode = '01') => x.fake.numbers.push({ serial, ItemCode, DistNumber, SysNumber, Quantity, WhsCode });
  for (let i = 1; i <= 7; i++) put(true, 'S1', `W${i}`, 100 + i); // more than one page
  put(true, 'S1', 'ELSEWHERE', 900, 1, '99'); put(false, 'B1', 'L1', 1, 6); put(false, 'B1', 'L2', 2, 2.5);
  assert.deepEqual(await x.sap.pullNumbers(x.u), { products: 2, numbers: 9, changed: 2, left: [] });
  assert.equal(lots(s), 'W1:1 W2:1 W3:1 W4:1 W5:1 W6:1 W7:1'); assert.equal(lots(b), 'L1:6 L2:2.5');
  assert.deepEqual([s, b, plain].map((p) => c.stockQty(x.db, p, x.s)), [7, 8.5, 4]);
  assert.equal(x.state().filter((r) => r.status === 'waiting').length, 0, 'loading sends nothing back');
  assert.equal((await x.sap.pullNumbers(x.u)).changed, 0);
  // Sold here while SAP is not told yet: W1 must stay sold.
  const sell = (code: string, type = x.cash) => x.sell({ lines: [{ product_id: s, qty: 1, lots: [{ code, qty: 1 }] }], payments: pay(1000, type) });
  sell('W1'); put(true, 'S1', 'W8', 108);
  assert.deepEqual((await x.sap.pullNumbers(x.u)).left, ['Watch']); assert.ok(!lots(s).includes('W1') && !lots(s).includes('W8'));
  await x.send(); allDone(x);
  assert.equal(x.fake.docs.Invoices!.at(-1)!.DocumentLines[0].SerialNumbers[0].SystemSerialNumber, 101);
  await x.sap.pullNumbers(x.u); assert.ok(!lots(s).includes('W1:') && lots(s).includes('W8:1'));
  // Bank transfer: accounting enters it by hand, so SAP still shows W2.
  sell('W2', x.db.get('SELECT id FROM payment_types WHERE manual=1')!.id);
  assert.deepEqual((await x.sap.pullNumbers(x.u)).left, []); assert.ok(!lots(s).includes('W2:'));
});
test('a serial number SAP does not have stops the sale there with a clear reason', async () => {
  const x = setup(), p = x.add('Watch', 1000, 'S1', 0 + 1); await x.send(); x.db.update('products', p, { series: 1 }); c.takeLots(x.db, x.u, x.db.get('SELECT * FROM products WHERE id=?', p)!, x.s, [{ code: 'NO', qty: 1 }]);
  x.sell({ lines: [{ product_id: p, qty: 1, lots: [{ code: 'NO', qty: 1 }] }], payments: [{ payment_type_id: x.cash, amount: 1000 }] }); await x.send();
  assert.deepEqual({ ...x.state().at(-1) }, { status: 'failed', error: 'SAP has no serial number NO: Watch' }); assert.equal(x.fake.docs.Invoices!.length, 0);
});
