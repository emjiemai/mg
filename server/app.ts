import { Hono, type Context } from 'hono';
import { createReadStream, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { AppError, checkPassword, hashPassword, hashToken, id, newToken, now, type Db, type Row } from './db.ts';
import * as core from './core.ts';
import { can, must, mustShop, type User } from './core.ts';
import { dashboard, dayEnd, dayStart, localDay, REPORTS, runReport, type Range } from './reports.ts';
import { ACCOUNTS, sapConfig, Sap } from './sap.ts';
import { ALL_PERMISSIONS } from '../shared/permissions.ts';
import { DIVISIONS, type Division } from '../shared/divisions.ts';

type Env = { Variables: { user: User; token: string } };
export const COOKIE = 'mg_session', DAYS = 14;
const json = (v: string) => JSON.parse(v);
const marks = (a: unknown[]) => a.map(() => '?').join(',');

function loadUser(db: Db, uid: string): User | null {
  const u = db.get('SELECT u.*, r.permissions, r.is_owner FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=? AND u.active=1', uid);
  return u ? { id: u.id, name: u.name, login: u.login, permissions: json(u.permissions), shop_ids: json(u.shop_ids), is_owner: !!u.is_owner } : null;
}
export function sessionUser(db: Db, token: string | undefined): User | null {
  const s = token && db.get('SELECT user_id FROM sessions WHERE token=? AND expires_at>?', hashToken(token), now());
  return s ? loadUser(db, s.user_id) : null;
}

/** home keeps the accounts and sessions of owners, peers are the other divisions, and onUsers runs after an account has changed. */
type Options = { setupCode?: string; sap?: Sap; report?: (text: string) => Promise<void>; division?: Division; home?: Db; peers?: Db[]; onUsers?: () => void };
export function createApp(db: Db, { setupCode, sap = new Sap(db, null), report, division = 'garmin', home = db, peers = [], onUsers }: Options = {}) {
  const app = new Hono<Env>();
  const body = async (c: Context): Promise<any> => { try { return (await c.req.json()) ?? {}; } catch { throw new AppError('Bad request'); } };

  app.onError((e, c) => {
    if (e instanceof AppError) return c.json({ error: e.message }, e.status as any);
    console.error(e);
    return c.json({ error: 'Something went wrong on the server' }, 500);
  });
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.req.method !== 'GET') {
      // Same-site cookie plus these two checks stop other websites from acting for a signed-in user.
      const origin = c.req.header('origin');
      if (origin && new URL(origin).host !== c.req.header('host')) throw new AppError('Wrong origin', 403);
      if (!c.req.header('content-type')?.startsWith('application/json')) throw new AppError('Bad request', 415);
    }
    await next();
  });

  /* ── Sign in ── */
  const signIn = (c: Context, uid: string) => {
    const token = newToken();
    db.run('DELETE FROM sessions WHERE expires_at<?', now());
    db.insert('sessions', { token: hashToken(token), user_id: uid, expires_at: new Date(Date.now() + DAYS * 86_400_000).toISOString() });
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Strict', path: '/', maxAge: DAYS * 86_400, secure: new URL(c.req.url).protocol === 'https:' || c.req.header('x-forwarded-proto') === 'https' });
  };
  const fromCookie = (c: Context) => {
    const token = getCookie(c, COOKIE), own = sessionUser(db, token);
    if (own || home === db) return own;
    // From the other division only an owner may come in.
    const boss = sessionUser(home, token);
    return boss?.is_owner ? loadUser(db, boss.id) : null;
  };
  const tries = new Map<string, { n: number; until: number }>();

  app.get('/api/state', (c) => c.json({ ready: !!db.get('SELECT 1 FROM users'), code: !!setupCode, user: fromCookie(c), company: db.setting('company') }));
  app.post('/api/setup', async (c) => {
    const d = await body(c);
    // Online, only the person who can read the server settings may create the owner.
    if (setupCode && hashToken(String(d.code ?? '').trim()) !== hashToken(setupCode)) throw new AppError('Wrong setup code', 403);
    signIn(c, core.setup(db, d)); return c.json({ ok: true }); });
  app.post('/api/login', async (c) => {
    const d = await body(c), key = String(d.login ?? '').trim().toLowerCase();
    const t = tries.get(key);
    if (t && t.n >= 5 && t.until > Date.now()) throw new AppError('Too many attempts. Wait a minute and try again.', 429);
    const u = db.get('SELECT id,pass FROM users WHERE login=? AND active=1', key);
    if (!u || !checkPassword(String(d.password ?? ''), u.pass)) {
      if (tries.size > 5000) tries.clear();
      tries.set(key, { n: (t && t.until > Date.now() ? t.n : 0) + 1, until: Date.now() + 60_000 });
      throw new AppError('Wrong login or password', 401);
    }
    tries.delete(key); signIn(c, u.id); db.audit(u.id, 'login');
    return c.json({ ok: true });
  });
  app.post('/api/logout', (c) => { const t = getCookie(c, COOKIE); if (t) db.run('DELETE FROM sessions WHERE token=?', hashToken(t)); deleteCookie(c, COOKIE, { path: '/' }); return c.json({ ok: true }); });

  app.use('/api/*', async (c, next) => { const u = fromCookie(c); if (!u) throw new AppError('Sign in first', 401); c.set('user', u); await next(); });
  const me = (c: Context<Env>) => c.get('user');
  const myShops = (u: User): string[] => db.all('SELECT id FROM shops ORDER BY rowid').map((s) => s.id).filter((s) => u.is_owner || !u.shop_ids.length || u.shop_ids.includes(s));
  const pickShops = (c: Context<Env>) => { const want = c.req.query('shop'); if (want) { mustShop(me(c), want); return [want]; } return myShops(me(c)); };
  const range = (c: Context<Env>): Range => {
    const ok = (v?: string) => (v && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : localDay());
    const g = c.req.query('group');
    return { from: ok(c.req.query('from')), to: ok(c.req.query('to')), shops: pickShops(c), group: g === 'month' || g === 'hour' ? g : 'day' };
  };

  /* ── The signed-in employee's own account ── */
  const thisSession = (c: Context) => hashToken(getCookie(c, COOKIE) ?? '');
  const endOthers = (c: Context<Env>) => db.run('DELETE FROM sessions WHERE user_id=? AND token<>?', me(c).id, thisSession(c));
  app.get('/api/account', (c) => {
    const u = me(c);
    return c.json({
      name: u.name, login: u.login, role: db.get('SELECT r.name FROM roles r JOIN users u ON u.role_id=r.id WHERE u.id=?', u.id)!.name,
      shops: u.is_owner || !u.shop_ids.length ? null : db.all(`SELECT name FROM shops WHERE id IN(${marks(u.shop_ids)}) ORDER BY rowid`, ...u.shop_ids).map((s) => s.name),
      others: db.get('SELECT COUNT(*) n FROM sessions WHERE user_id=? AND token<>? AND expires_at>?', u.id, thisSession(c), now())!.n,
    });
  });
  app.post('/api/account/password', async (c) => {
    const u = me(c), d = await body(c), key = `password:${u.id}`, t = tries.get(key);
    if (t && t.n >= 5 && t.until > Date.now()) throw new AppError('Too many attempts. Wait a minute and try again.', 429);
    if (!checkPassword(String(d.current ?? ''), db.get('SELECT pass FROM users WHERE id=?', u.id)!.pass)) {
      tries.set(key, { n: (t && t.until > Date.now() ? t.n : 0) + 1, until: Date.now() + 60_000 });
      throw new AppError('The current password is wrong');
    }
    if (typeof d.password !== 'string' || d.password.length < 8) throw new AppError('The password needs at least 8 characters');
    tries.delete(key);
    db.tx(() => { db.update('users', u.id, { pass: hashPassword(d.password) }); endOthers(c); db.audit(u.id, 'password.change'); });
    return c.json({ ok: true });
  });
  app.post('/api/account/sign-out-others', (c) => { endOthers(c); return c.json({ ok: true }); });

  /* ── A full copy of the data, for the owner ── */
  app.get('/api/backup', (c) => {
    if (!me(c).is_owner) throw new AppError('Only an owner can do this', 403);
    const file = join(tmpdir(), `mg-${id()}.db`), drop = () => rmSync(file, { force: true });
    try { db.run('VACUUM INTO ?', file); } catch (e) { drop(); throw e; }
    db.audit(me(c).id, 'backup');
    const stream = createReadStream(file).on('close', drop);
    return c.body(Readable.toWeb(stream) as ReadableStream, 200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(statSync(file).size), 'Content-Disposition': `attachment; filename="${division}-${localDay()}.db"` });
  });

  /* ── Reference data every screen needs ── */
  /* ── Reports to the developer ── */
  app.post('/api/problems', async (c) => {
    const u = me(c), d = await body(c), text = String(d.text ?? '').trim().slice(0, 2000), page = String(d.page ?? '').slice(0, 100);
    if (!text) throw new AppError('Write what happened');
    if (db.get('SELECT COUNT(*) n FROM problems WHERE user_id=? AND at>?', u.id, new Date(Date.now() - 3_600_000).toISOString())!.n >= 10) throw new AppError('Too many reports. Try again later.', 429);
    const row = Number(db.run('INSERT INTO problems(user_id,page,text,at) VALUES(?,?,?,?)', u.id, page, text, now()).lastInsertRowid);
    // It is saved first, so a failed delivery loses nothing.
    let sent = false;
    if (report) {
      const company = db.get("SELECT value FROM settings WHERE key='company'")?.value ?? '';
      try { await report(`${company}\n${u.name} · /${page}\n\n${text}`); sent = true; db.run('UPDATE problems SET sent=1 WHERE id=?', row); }
      catch (e) { console.error('A report could not be delivered:', (e as Error).message); }
    }
    return c.json({ sent });
  });
  app.get('/api/problems', (c) => {
    if (!me(c).is_owner) throw new AppError('Not allowed', 403);
    return c.json(db.all('SELECT p.id, p.text, p.page, p.at, p.sent, u.name user FROM problems p JOIN users u ON u.id=p.user_id ORDER BY p.id DESC LIMIT 20'));
  });
  app.get('/api/boot', (c) => {
    const u = me(c), shops = myShops(u), s = marks(shops);
    return c.json({
      user: u, division, divisions: peers.length ? DIVISIONS.filter((d) => u.is_owner || d.id === division) : [], company: db.setting('company'), receipt_footer: db.setting('receipt_footer'), vat: db.setting('vat'), sap: sap.on,
      shops: db.all(`SELECT * FROM shops WHERE id IN(${s}) ORDER BY rowid`, ...shops),
      all_shops: db.all('SELECT id,name FROM shops ORDER BY rowid'),
      cashboxes: db.all(`SELECT b.*, h.id shift_id, h.opened_at FROM cashboxes b LEFT JOIN shifts h ON h.cashbox_id=b.id AND h.closed_at IS NULL WHERE b.shop_id IN(${s}) ORDER BY b.rowid`, ...shops),
      payment_types: db.all("SELECT *, (SELECT json_group_object(shop_id, account) FROM shop_accounts WHERE payment_type_id=payment_types.id) shop_accounts FROM payment_types ORDER BY sort,name").map((p) => ({ ...p, shop_accounts: json(p.shop_accounts) })),
      categories: db.all('SELECT * FROM categories ORDER BY name'), brands: db.all('SELECT * FROM brands ORDER BY name'), suppliers: db.all('SELECT * FROM suppliers ORDER BY name'),
      attributes: db.all('SELECT * FROM attributes ORDER BY name'), characteristics: db.all('SELECT * FROM characteristics ORDER BY name'),
      loyalty: db.all('SELECT * FROM loyalty ORDER BY name').map((l) => ({ ...l, tiers: json(l.tiers) })),
      fin_categories: db.all('SELECT * FROM fin_categories ORDER BY kind DESC,name'),
      users: db.all('SELECT id,name,active FROM users ORDER BY name'),
      reports: Object.entries(REPORTS).map(([key, r]) => ({ key, title: r.title, section: r.section })),
    });
  });

  /* ── Catalog ── */
  const productRows = (u: User, shop: string) => {
    const seeCost = can(u, 'products.cost'), lots = new Map<string, core.Lot[]>();
    for (const l of db.all('SELECT product_id, code, qty FROM lots WHERE shop_id=? ORDER BY rowid', shop)) lots.set(l.product_id, [...(lots.get(l.product_id) ?? []), { code: l.code, qty: l.qty }]);
    return db.all(`SELECT p.*, COALESCE(pr.retail,0) retail, COALESCE(pr.supply,0) supply, COALESCE(s.qty,0) qty, COALESCE(h.q,0) held,
      (SELECT COALESCE(SUM(qty),0) FROM stock WHERE product_id=p.id) qty_all,
      (SELECT id FROM photos WHERE product_id IN(p.id,p.parent_id) ORDER BY product_id=p.id DESC, sort LIMIT 1) photo
      FROM products p LEFT JOIN prices pr ON pr.product_id=p.id AND pr.shop_id=? LEFT JOIN stock s ON s.product_id=p.id AND s.shop_id=?
      LEFT JOIN (SELECT product_id, SUM(qty) q FROM held_items WHERE shop_id=? GROUP BY product_id) h ON h.product_id=p.id ORDER BY p.name`, shop, shop, shop)
      .map((p) => ({ ...p, attributes: json(p.attributes), traits: json(p.traits), supply: seeCost ? p.supply : null, lots: lots.get(p.id) ?? [] }));
  };
  app.get('/api/catalog', (c) => {
    must(me(c), 'products.view');
    const shop = pickShops(c)[0];
    return c.json({ shop, products: productRows(me(c), shop), promos: core.loadPromos(db), at: now() });
  });
  app.get('/api/products/:id', (c) => {
    const u = me(c); must(u, 'products.view');
    const p = db.get('SELECT * FROM products WHERE id=?', c.req.param('id'));
    if (!p) throw new AppError('Product not found', 404);
    const seeCost = can(u, 'products.cost'), shops = myShops(u);
    return c.json({
      ...p, attributes: json(p.attributes), traits: json(p.traits),
      photos: db.all('SELECT id FROM photos WHERE product_id=? ORDER BY sort', p.id).map((x) => x.id),
      parts: db.all('SELECT b.product_id, b.qty, p.name FROM bundle_items b JOIN products p ON p.id=b.product_id WHERE bundle_id=?', p.id),
      shops: db.all(`SELECT s.id, s.name, COALESCE(st.qty,0) qty, COALESCE(pr.retail,0) retail, COALESCE(pr.supply,0) supply FROM shops s LEFT JOIN stock st ON st.shop_id=s.id AND st.product_id=? LEFT JOIN prices pr ON pr.shop_id=s.id AND pr.product_id=? WHERE s.id IN(${marks(shops)})`, p.id, p.id, ...shops).map((x) => ({ ...x, supply: seeCost ? x.supply : null, lots: core.stockLots(db, p.id, x.id) })),
      movements: db.all(`SELECT m.at, m.qty, m.kind, s.name shop, u.name user FROM movements m JOIN shops s ON s.id=m.shop_id LEFT JOIN users u ON u.id=m.user_id WHERE m.product_id=? AND m.shop_id IN(${marks(shops)}) ORDER BY m.id DESC LIMIT 100`, p.id, ...shops),
    });
  });
  app.post('/api/products', async (c) => c.json({ id: core.saveProduct(db, me(c), await body(c)) }));
  app.post('/api/products/bulk', async (c) => { const d = await body(c); core.bulkProducts(db, me(c), d.ids, d.set); return c.json({ ok: true }); });
  app.post('/api/products/import', async (c) => { const d = await body(c); return c.json(core.importProducts(db, me(c), d.rows, d.shop_id, d.options)); });

  app.post('/api/products/:id/photos', async (c) => c.json({ id: core.addPhoto(db, me(c), c.req.param('id'), await body(c)) }));
  app.get('/api/photos/:id/:size', (c) => {
    must(me(c), 'products.view');
    const p = db.get(`SELECT ${c.req.param('size') === 'full' ? 'full' : 'thumb'} b FROM photos WHERE id=?`, c.req.param('id'));
    if (!p) throw new AppError('Photo not found', 404);
    // A photo never changes under the same id, so the device may keep it.
    return c.body(p.b, 200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
  });
  app.post('/api/photos/:id/main', (c) => { core.mainPhoto(db, me(c), c.req.param('id')); return c.json({ ok: true }); });
  app.delete('/api/photos/:id', (c) => { must(me(c), 'products.edit'); db.run('DELETE FROM photos WHERE id=?', c.req.param('id')); return c.json({ ok: true }); });

  /* ── Small lists ── */
  const LISTS: Record<string, { perm: string; fields: string[]; uses: [string, string][]; soft?: boolean }> = {
    categories: { perm: 'products.edit', fields: ['name', 'parent_id', 'deleted'], uses: [], soft: true },
    attributes: { perm: 'products.edit', fields: ['name', 'deleted'], uses: [], soft: true },
    characteristics: { perm: 'products.edit', fields: ['name', 'deleted'], uses: [], soft: true },
    brands: { perm: 'products.edit', fields: ['name', 'deleted'], uses: [], soft: true },
    suppliers: { perm: 'stock.import', fields: ['name', 'phone', 'note', 'markup'], uses: [['products', 'supplier_id'], ['documents', 'supplier_id'], ['cash_ops', 'supplier_id']] },
    fin_categories: { perm: 'finance.edit', fields: ['name', 'kind'], uses: [['cash_ops', 'category_id']] },
    payment_types: { perm: 'settings.manage', fields: ['name', 'active', 'sap_account'], uses: [['cash_ops', 'payment_type_id']] },
    cashboxes: { perm: 'settings.manage', fields: ['name', 'shop_id', 'active'], uses: [['shifts', 'cashbox_id'], ['cash_ops', 'cashbox_id']] },
  };
  const list = (c: Context<Env>) => { const k = c.req.param('list')!; if (!Object.hasOwn(LISTS, k)) throw new AppError('Not found', 404); must(me(c), LISTS[k].perm); return { k, ...LISTS[k] }; };
  app.post('/api/lists/:list', async (c) => {
    const l = list(c), d = await body(c);
    const row = Object.fromEntries(l.fields.filter((f) => d[f] !== undefined).map((f) => [f, typeof d[f] === 'boolean' ? Number(d[f]) : d[f] === '' && f.endsWith('_id') ? null : d[f]]));
    if (!d.id || row.name !== undefined) { row.name = String(row.name ?? '').trim(); if (!row.name) throw new AppError('Enter a name'); }
    if (l.k === 'fin_categories' && !d.id && !['income', 'expense'].includes(row.kind)) throw new AppError('Choose income or expense');
    if (l.k === 'categories' && d.id && row.parent_id) for (let p: string | null = row.parent_id; p; p = db.get('SELECT parent_id FROM categories WHERE id=?', p)?.parent_id ?? null) if (p === d.id) throw new AppError('A category cannot be inside itself');
    if (l.k === 'brands' && db.get('SELECT 1 FROM brands WHERE fold(name)=fold(?) AND id<>?', row.name, d.id ?? '')) throw new AppError('This name already exists', 409);
    if ((l.k === 'attributes' || l.k === 'characteristics') && row.name !== undefined) {
      if (db.get(`SELECT 1 FROM ${l.k} WHERE fold(name)=fold(?) AND id<>?`, row.name, d.id ?? '')) throw new AppError('This name already exists', 409);
      // Variations keep the property's name, so renaming it has to reach them.
      const old = l.k === 'attributes' && d.id ? db.get('SELECT name FROM attributes WHERE id=?', d.id)?.name : undefined;
      if (old && old !== row.name) for (const p of db.all('SELECT id, attributes FROM products')) { const a = json(p.attributes); if (old in a) db.update('products', p.id, { attributes: JSON.stringify(Object.fromEntries(Object.entries(a).map(([k, v]) => [k === old ? row.name : k, v]))) }); }
    }
    if (d.id) db.update(l.k, d.id, row); else { d.id = id(); db.insert(l.k, { id: d.id, ...row }); }
    if (l.k === 'payment_types' && d.shop_accounts) for (const [shop, v] of Object.entries(d.shop_accounts)) {
      if (!db.get('SELECT 1 FROM shops WHERE id=?', shop)) throw new AppError('Choose a shop');
      if (String(v ?? '').trim()) db.run('INSERT INTO shop_accounts(shop_id,payment_type_id,account) VALUES(?,?,?) ON CONFLICT DO UPDATE SET account=excluded.account', shop, d.id, String(v).trim());
      else db.run('DELETE FROM shop_accounts WHERE shop_id=? AND payment_type_id=?', shop, d.id);
    }
    return c.json({ id: d.id });
  });
  app.delete('/api/lists/:list/:id', (c) => {
    const l = list(c), x = c.req.param('id');
    if (l.uses.some(([tb, f]) => db.get(`SELECT 1 FROM ${tb} WHERE ${f}=? LIMIT 1`, x))) throw new AppError('This is in use and cannot be deleted', 409);
    if (l.k === 'payment_types' && db.get('SELECT 1 FROM payment_types WHERE id=? AND is_cash=1', x)) throw new AppError('Cash cannot be deleted', 409);
    if (l.soft) db.update(l.k, x, { deleted: 1 }); else db.run(`DELETE FROM ${l.k} WHERE id=?`, x);
    return c.json({ ok: true });
  });
  /* ── Notifications for owners ── */
  const owner = (c: Context<Env>) => { const u = me(c); if (!u.is_owner) throw new AppError('You do not have permission for this', 403); return u; };
  const seen = (u: User): number => db.get('SELECT seen FROM notice_reads WHERE user_id=?', u.id)?.seen ?? 0;
  // An owner's own actions are listed, but are not counted as news to them.
  app.get('/api/notices/count', (c) => { const u = owner(c); return c.json({ unread: db.get('SELECT COUNT(*) n FROM notices WHERE id>? AND user_id<>?', seen(u), u.id)!.n }); });
  app.get('/api/notices', (c) => {
    const u = owner(c), from = seen(u);
    return c.json({ rows: db.all(`SELECT n.id, n.kind, n.at, n.user_id, us.name user, d.number, s.name from_shop, ts.name to_shop, COALESCE(SUM(i.qty),0) units, COALESCE(SUM(i.fact_qty),0) received
      FROM notices n JOIN documents d ON d.id=n.doc_id JOIN shops s ON s.id=d.shop_id JOIN shops ts ON ts.id=d.to_shop_id LEFT JOIN users us ON us.id=n.user_id LEFT JOIN document_items i ON i.doc_id=d.id
      GROUP BY n.id ORDER BY n.id DESC LIMIT 100`).map(({ user_id, ...n }) => ({ ...n, unread: n.id > from && user_id !== u.id })) });
  });
  app.post('/api/notices/seen', async (c) => {
    const u = owner(c), d = await body(c);
    db.run('INSERT INTO notice_reads(user_id,seen) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET seen=MAX(seen,excluded.seen)', u.id, core.int(d.up_to, 'Notification', 0));
    return c.json({ ok: true });
  });
  app.get('/api/suppliers', (c) => { must(me(c), 'stock.import'); return c.json(db.all('SELECT * FROM suppliers ORDER BY name').map((s) => ({ ...s, ...core.supplierBalance(db, s.id) }))); });

  /* ── What is left, per product and warehouse ── */
  app.get('/api/stock', (c) => {
    const u = me(c); must(u, 'stock.view'); const shops = myShops(u);
    return c.json(db.all(`SELECT p.id || ' ' || s.id id, p.name, p.sku, p.barcode, s.id shop_id, s.name shop, COALESCE(st.qty,0) qty, p.series, (SELECT json_group_array(json_object('code', l.code, 'qty', l.qty)) FROM lots l WHERE l.product_id=p.id AND l.shop_id=s.id) lots
      FROM products p JOIN shops s ON s.id IN(${marks(shops)}) LEFT JOIN stock st ON st.product_id=p.id AND st.shop_id=s.id
      WHERE p.type='product' AND p.is_variative=0 AND (p.archived=0 OR COALESCE(st.qty,0)<>0) ORDER BY p.name, s.name`, ...shops).map((x) => ({ ...x, lots: json(x.lots) })));
  });

  // What has been ordered from suppliers, what has arrived, and what is still on the way. A draft is not ordered yet.
  app.get('/api/order-totals', (c) => {
    const u = me(c); must(u, 'stock.view'); const shops = myShops(u);
    return c.json(db.all(`SELECT i.product_id || ' ' || d.supplier_id id, p.name, d.supplier_id, sp.name supplier, SUM(i.qty) ordered,
      SUM(CASE WHEN d.status='finished' THEN COALESCE(i.fact_qty,0) ELSE 0 END) received, SUM(CASE WHEN d.status='sent' THEN i.qty ELSE 0 END) coming
      FROM document_items i JOIN documents d ON d.id=i.doc_id JOIN products p ON p.id=i.product_id JOIN suppliers sp ON sp.id=d.supplier_id
      WHERE d.type='order' AND d.status IN('sent','finished') AND d.shop_id IN(${marks(shops)}) GROUP BY i.product_id, d.supplier_id ORDER BY p.name, sp.name`, ...shops));
  });

  /* ── The daily cash sheet ── */
  app.get('/api/cash-days', (c) => {
    const u = me(c); must(u, 'sales.sell'); const shop = pickShops(c)[0];
    const all = db.all(`SELECT d.*, s.name shop, o.name opened_name, k.name closed_name, g.name signed_name FROM cash_days d JOIN shops s ON s.id=d.shop_id
      LEFT JOIN users o ON o.id=d.opened_by LEFT JOIN users k ON k.id=d.closed_by LEFT JOIN users g ON g.id=d.signed_by WHERE d.shop_id=? ORDER BY d.date DESC LIMIT 200`, shop);
    const at = new Date().toISOString();
    const rows: Record<string, any>[] = all.map((d, i) => {
      const flow = d.closed_at ? d : core.cashFlow(db, d.shop_id, d.opened_at, at), before = all[i + 1];
      const received = d.takings ? JSON.parse(d.takings) : core.takings(db, d.shop_id, d.opened_at, d.closed_at ?? at);
      return { ...d, takings: received, income: flow.income, outgo: flow.outgo, difference: d.closed_at ? d.closing - (d.opening + d.income - d.outgo) : null, gap: before?.closed_at ? d.opening - before.closing : 0 };
    });
    return c.json({ today: localDay(), last: rows.find((d) => d.closed_at)?.closing ?? null, rows });
  });
  app.post('/api/cash-days', async (c) => c.json({ id: core.openCashDay(db, me(c), await body(c), localDay()) }));
  app.post('/api/cash-days/:id/close', async (c) => { core.closeCashDay(db, me(c), c.req.param('id'), await body(c)); return c.json({ ok: true }); });
  app.post('/api/cash-days/:id/sign', (c) => { core.signCashDay(db, me(c), c.req.param('id')); return c.json({ ok: true }); });

  /* ── Warehouse documents ── */
  app.get('/api/documents', (c) => {
    const u = me(c); must(u, 'stock.view'); const shops = myShops(u), type = c.req.query('type') ?? 'import';
    return c.json(db.all(`SELECT d.*, s.name shop, ts.name to_shop, sp.name supplier, us.name user, COUNT(i.id) lines, COALESCE(SUM(i.qty),0) ordered, COALESCE(SUM(i.fact_qty),0) received,
      COALESCE(SUM(MAX(i.fact_qty-i.qty,0)),0) surplus, COALESCE(SUM(MAX(i.qty-i.fact_qty,0)),0) shortage, COALESCE(SUM((i.fact_qty-i.qty)*i.${can(u, 'products.cost') ? 'supply' : 'retail'}),0) diff_amount, COALESCE(SUM(COALESCE(i.fact_qty,i.qty)),0) units, COALESCE(SUM(COALESCE(i.fact_qty,i.qty)*i.${can(u, 'products.cost') ? 'supply' : 'retail'}),0) amount
      FROM documents d JOIN shops s ON s.id=d.shop_id LEFT JOIN shops ts ON ts.id=d.to_shop_id LEFT JOIN suppliers sp ON sp.id=d.supplier_id JOIN users us ON us.id=d.user_id LEFT JOIN document_items i ON i.doc_id=d.id
      WHERE d.type=? AND (d.shop_id IN(${marks(shops)}) OR d.to_shop_id IN(${marks(shops)})) GROUP BY d.id ORDER BY d.number DESC LIMIT 500`, type, ...shops, ...shops));
  });
  app.get('/api/documents/:id', (c) => {
    const u = me(c); must(u, 'stock.view');
    const d = db.get('SELECT * FROM documents WHERE id=?', c.req.param('id'));
    if (!d) throw new AppError('Document not found', 404);
    const shops = myShops(u);
    if (!shops.includes(d.shop_id) && !shops.includes(d.to_shop_id)) throw new AppError('You have no access to this shop', 403);
    return c.json({ ...d, items: db.all('SELECT i.*, p.name, p.barcode, p.unit, p.divisible, p.series FROM document_items i JOIN products p ON p.id=i.product_id WHERE doc_id=? ORDER BY i.rowid', d.id).map((i) => ({ ...i, lots: core.readLots(i.lots), fact_lots: i.fact_lots && core.readLots(i.fact_lots) })) });
  });
  /** What became of a record in SAP, so nobody is told "successful" too early. Waits a few seconds; the queue goes on by itself after that. Null when nothing is sent to SAP. */
  const inSap = async (kind: 'sale' | 'stock', ref: string) => {
    const row = () => db.get('SELECT status, error FROM sap_queue WHERE kind=? AND ref_id=? ORDER BY id DESC LIMIT 1', kind, ref) ?? null;
    if (row()?.status === 'waiting') { let id; await Promise.race([sap.drain().catch(console.error), new Promise((ok) => { id = setTimeout(ok, 5000); })]); clearTimeout(id); }
    return kind === 'sale' && db.get(`SELECT 1 FROM orders o WHERE o.id=? AND ${core.BY_HAND}`, ref) ? { status: 'skipped' } : row();
  };
  app.post('/api/documents', async (c) => c.json({ id: core.saveDocument(db, me(c), await body(c)) }));
  app.post('/api/documents/:id/:action', async (c) => { const d = await body(c); core.advanceDocument(db, me(c), c.req.param('id'), c.req.param('action') as any, d.facts ?? {}, d.fact_lots ?? {}); return c.json({ ok: true, sap: await inSap('stock', c.req.param('id')) }); });

  /* ── Till ── */
  app.post('/api/sales/quote', async (c) => c.json(core.quoteSale(db, me(c), await body(c))));
  app.post('/api/sales', async (c) => { const r = core.createSale(db, me(c), await body(c)); return c.json({ ...r, sap: await inSap('sale', r.id) }); });
  app.post('/api/sales/:id/cancel', async (c) => { const r = core.voidSale(db, me(c), c.req.param('id'), await body(c)); return c.json({ ...r, sap: await inSap('sale', r.id) }); });
  app.get('/api/sales', (c) => {
    const u = me(c); if (!can(u, 'sales.history')) must(u, 'sales.return');
    const r = range(c), term = (c.req.query('q') ?? '').trim();
    const num = /^#?\d{1,9}$/.test(term) ? Number(term.replace('#', '')) : null;
    const byLot = 'o.id IN (SELECT i.order_id FROM order_items i, json_each(i.lots) j WHERE fold(json_extract(j.value, \'$.code\'))=fold(?))';
    const where = num !== null ? `(o.number=? OR ${byLot})` : term ? `(o.customer_id IN (SELECT id FROM customers WHERE fold(name) LIKE fold(?) OR phone LIKE ?) OR ${byLot})` : 'o.at>=? AND o.at<?';
    const args = num !== null ? [num, term] : term ? [`%${term}%`, `%${term}%`, term] : [dayStart(r.from), dayEnd(r.to)];
    return c.json(db.all(`SELECT o.*, s.name shop, cu.name customer, u.name cashier, vu.name void_name, (SELECT number FROM orders v WHERE v.void_order=o.id) undoes, ${core.BY_HAND} sap_by_hand, (SELECT SUM(qty) FROM order_items WHERE order_id=o.id) units, (SELECT GROUP_CONCAT(DISTINCT p.name) FROM cash_ops x JOIN payment_types p ON p.id=x.payment_type_id WHERE x.ref_id=o.id) payments, (SELECT amount FROM debts WHERE order_id=o.id) debt, (SELECT json_group_array(json_object('name', p.name, 'amount', x.amount, 'sap_account', ${core.ACCOUNT_OF})) FROM cash_ops x JOIN payment_types p ON p.id=x.payment_type_id JOIN cashboxes b ON b.id=x.cashbox_id WHERE x.ref_id=o.id) pays
      FROM orders o JOIN shops s ON s.id=o.shop_id JOIN users u ON u.id=o.cashier_id LEFT JOIN customers cu ON cu.id=o.customer_id LEFT JOIN users vu ON vu.id=o.void_by WHERE ${where} AND o.shop_id IN(${marks(r.shops)}) ORDER BY o.at DESC LIMIT 1000`, ...args, ...r.shops).map((o) => ({ ...o, pays: json(o.pays) })));
  });
  app.get('/api/sales/:id', (c) => {
    const u = me(c);
    const o = db.get(`SELECT o.*, s.name shop, s.address shop_address, s.phone shop_phone, u.name cashier, cu.name customer, cu.phone customer_phone, vu.name void_name, (SELECT number FROM orders v WHERE v.void_order=o.id) undoes, ${core.BY_HAND} sap_by_hand FROM orders o JOIN shops s ON s.id=o.shop_id JOIN users u ON u.id=o.cashier_id LEFT JOIN customers cu ON cu.id=o.customer_id LEFT JOIN users vu ON vu.id=o.void_by WHERE o.id=?`, c.req.param('id'));
    if (!o) throw new AppError('Receipt not found', 404);
    mustShop(u, o.shop_id);
    if (o.cashier_id !== u.id && !can(u, 'sales.history')) must(u, 'sales.return');
    return c.json({
      ...o,
      items: db.all('SELECT i.id, i.kind, i.product_id, i.qty, i.price, i.discount, i.total, i.returned_qty, i.vat, i.lots, p.name, p.sku, p.unit, p.divisible, p.series, u.name seller FROM order_items i JOIN products p ON p.id=i.product_id LEFT JOIN users u ON u.id=i.seller_id WHERE order_id=? ORDER BY i.rowid', o.id).map((i) => ({ ...i, lots: core.readLots(i.lots), lots_left: i.kind === 'sale' ? core.lotsLeft(db, i) : [] })),
      payments: db.all(`SELECT p.name, x.amount, ${core.ACCOUNT_OF} sap_account FROM cash_ops x JOIN payment_types p ON p.id=x.payment_type_id JOIN cashboxes b ON b.id=x.cashbox_id WHERE x.ref_id=?`, o.id),
      gift: db.get('SELECT COALESCE(SUM(amount),0) a FROM gift_uses WHERE order_id=?', o.id)!.a, debt: db.get('SELECT * FROM debts WHERE order_id=?', o.id) ?? null,
      sap: db.get("SELECT status, sap_num FROM sap_queue WHERE kind='sale' AND ref_id=?", o.id) ?? null,
    });
  });
  app.get('/api/held', (c) => { must(me(c), 'sales.sell'); const s = pickShops(c); return c.json(db.all(`SELECT h.*, u.name user, cu.name customer FROM held h JOIN users u ON u.id=h.user_id LEFT JOIN customers cu ON cu.id=h.customer_id WHERE h.shop_id IN(${marks(s)}) ORDER BY h.at DESC`, ...s).map((h) => ({ ...h, cart: json(h.cart) }))); });
  app.post('/api/held', async (c) => c.json({ id: core.holdCart(db, me(c), await body(c)) }));
  app.delete('/api/held/:id', (c) => { const u = me(c); must(u, 'sales.sell'); const h = db.get('SELECT * FROM held WHERE id=?', c.req.param('id')); if (h) { mustShop(u, h.shop_id); db.run('DELETE FROM held WHERE id=?', h.id); db.audit(u.id, 'held.delete', `#${h.number}`); } return c.json({ ok: true }); });

  app.post('/api/shifts/open', async (c) => c.json({ id: core.startShift(db, me(c), await body(c)) }));
  app.post('/api/shifts/close', async (c) => c.json(core.endShift(db, me(c), await body(c))));
  app.get('/api/shifts', (c) => {
    const u = me(c); must(u, 'shift.manage'); const s = pickShops(c);
    return c.json(db.all(`SELECT h.*, b.name cashbox, s.name shop, a.name opened_name, z.name closed_name FROM shifts h JOIN cashboxes b ON b.id=h.cashbox_id JOIN shops s ON s.id=b.shop_id JOIN users a ON a.id=h.opened_by LEFT JOIN users z ON z.id=h.closed_by WHERE b.shop_id IN(${marks(s)}) ORDER BY h.opened_at DESC LIMIT 200`, ...s)
      .map((h) => ({ ...h, expected: h.closed_at ? h.expected : core.shiftCash(db, h), lines: db.all('SELECT p.name, x.kind, SUM(x.amount) amount, COUNT(*) n FROM cash_ops x JOIN payment_types p ON p.id=x.payment_type_id WHERE x.shift_id=? GROUP BY p.id, x.kind ORDER BY p.sort', h.id) })));
  });

  /* ── Money ── */
  app.get('/api/money', (c) => {
    must(me(c), 'finance.view'); const r = range(c), s = marks(r.shops);
    return c.json({
      balances: db.all(`SELECT b.name cashbox, s.name shop, p.name payment, SUM(o.amount) amount FROM cash_ops o JOIN cashboxes b ON b.id=o.cashbox_id JOIN shops s ON s.id=b.shop_id JOIN payment_types p ON p.id=o.payment_type_id WHERE b.shop_id IN(${s}) GROUP BY b.id,p.id HAVING SUM(o.amount)<>0 ORDER BY s.name,b.name,p.sort`, ...r.shops),
      ops: REPORTS.cashflow.run(db, r).rows,
    });
  });
  app.post('/api/money', async (c) => { core.moneyOperation(db, me(c), await body(c)); return c.json({ ok: true }); });

  /* ── Customers ── */
  const customerOut = (x: Row) => ({ ...x, tags: json(x.tags) });
  app.get('/api/customers', (c) => {
    must(me(c), 'customers.view'); const term = (c.req.query('q') ?? '').trim(), digits = term.replace(/[^\d]/g, '');
    return c.json(db.all(`SELECT c.*, COALESCE(o.spent,0) spent, COALESCE(o.visits,0) visits, o.last, COALESCE(d.debt,0) debt FROM customers c
      LEFT JOIN (SELECT customer_id, SUM(total) spent, SUM(type<>'RETURN' AND void_at IS NULL) visits, MAX(at) last FROM orders GROUP BY customer_id) o ON o.customer_id=c.id
      LEFT JOIN (SELECT customer_id, SUM(amount-paid-cancelled) debt FROM debts GROUP BY customer_id) d ON d.customer_id=c.id
      WHERE ?='' OR fold(c.name) LIKE fold(?) OR (?<>'' AND (c.phone LIKE ? OR c.card_code=?)) ORDER BY c.created_at DESC LIMIT ?`, term, `%${term}%`, digits, `%${digits}%`, digits, Math.min(5000, Number(c.req.query('limit')) || 1000))
      .map((x) => ({ ...customerOut(x), loyalty: core.customerLoyalty(db, x) })));
  });
  app.get('/api/customers/:id', (c) => {
    const u = me(c); must(u, 'customers.view'); const x = db.get('SELECT * FROM customers WHERE id=?', c.req.param('id'));
    if (!x) throw new AppError('Customer not found', 404);
    return c.json({
      ...customerOut(x), loyalty: core.customerLoyalty(db, x), spent: core.customerSpent(db, x.id),
      stats: db.get("SELECT SUM(type<>'RETURN' AND void_at IS NULL) visits, MIN(at) first, MAX(at) last FROM orders WHERE customer_id=?", x.id),
      orders: db.all('SELECT o.id,o.number,o.type,o.total,o.at,s.name shop FROM orders o JOIN shops s ON s.id=o.shop_id WHERE customer_id=? ORDER BY at DESC LIMIT 100', x.id),
      favourites: db.all("SELECT p.name, SUM(i.qty) n FROM order_items i JOIN orders o ON o.id=i.order_id JOIN products p ON p.id=i.product_id WHERE o.customer_id=? AND i.kind='sale' AND o.void_at IS NULL GROUP BY p.id ORDER BY n DESC LIMIT 5", x.id),
      debts: db.all('SELECT * FROM debts WHERE customer_id=? ORDER BY at DESC', x.id).map((d) => ({ ...d, left: core.debtLeft(d) })),
      files: db.all('SELECT id, name, at FROM customer_files WHERE customer_id=? ORDER BY at', x.id),
      notes: db.all('SELECT n.*, u.name user FROM customer_notes n LEFT JOIN users u ON u.id=n.user_id WHERE customer_id=? ORDER BY at DESC', x.id),
    });
  });
  app.post('/api/customers', async (c) => c.json({ id: core.saveCustomer(db, me(c), await body(c)) }));
  app.post('/api/customers/:id/files', async (c) => c.json({ id: core.addCustomerFile(db, me(c), c.req.param('id'), await body(c)) }));
  app.get('/api/customer-files/:id', (c) => {
    must(me(c), 'customers.view');
    const f = db.get('SELECT name, type, data FROM customer_files WHERE id=?', c.req.param('id'));
    if (!f) throw new AppError('File not found', 404);
    // Identity documents are never kept in a browser cache.
    return c.body(f.data, 200, { 'Content-Type': f.type, 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  });
  app.delete('/api/customer-files/:id', (c) => { core.removeCustomerFile(db, me(c), c.req.param('id')); return c.json({ ok: true }); });
  app.post('/api/customers/:id/notes', async (c) => { must(me(c), 'customers.edit'); const d = await body(c); if (!d.text?.trim()) throw new AppError('Write a note first'); db.insert('customer_notes', { id: id(), customer_id: c.req.param('id'), text: d.text.trim(), important: d.important ? 1 : 0, user_id: me(c).id, at: now() }); return c.json({ ok: true }); });
  app.get('/api/debts', (c) => { must(me(c), 'debts.manage'); const s = pickShops(c); return c.json(db.all(`SELECT d.*, s.name shop, c.name customer, c.phone, o.number FROM debts d JOIN shops s ON s.id=d.shop_id JOIN customers c ON c.id=d.customer_id LEFT JOIN orders o ON o.id=d.order_id WHERE d.shop_id IN(${marks(s)}) ORDER BY (d.amount-d.paid-d.cancelled)=0, d.due_date IS NULL, d.due_date`, ...s).map((d) => ({ ...d, left: core.debtLeft(d) }))); });
  app.post('/api/debts/repay', async (c) => { const d = await body(c); (d.debt_id ? core.repayDebt : core.repayAll)(db, me(c), d); return c.json({ ok: true }); });
  app.get('/api/debts/repayments', (c) => { must(me(c), 'debts.manage'); const s = pickShops(c); return c.json(db.all(`SELECT x.id, x.at, x.amount, c.name customer, s.name shop, p.name payment, u.name user FROM cash_ops x JOIN debts d ON d.id=x.ref_id JOIN customers c ON c.id=d.customer_id JOIN shops s ON s.id=d.shop_id JOIN payment_types p ON p.id=x.payment_type_id JOIN users u ON u.id=x.user_id WHERE x.kind='debt_repay' AND d.shop_id IN(${marks(s)}) ORDER BY x.at DESC LIMIT 1000`, ...s)); });

  /* ── Marketing ── */
  const KINDS = ['PERCENT', 'FIXED_PRICE', 'N_PLUS_M', 'CAROUSEL', 'RECEIPT_SUM', 'ITEM_COUNT_PRODUCT', 'ITEM_COUNT_CART'];
  const tiersOk = (v: any) => Array.isArray(v) && v.length > 0 && v.every((x) => Number(x.from) >= 0 && Number(x.percent) >= 0 && Number(x.percent) <= 100);
  app.get('/api/promos', (c) => { must(me(c), 'marketing.manage'); return c.json(core.loadPromos(db)); });
  app.post('/api/promos', async (c) => {
    must(me(c), 'marketing.manage'); const d = await body(c), g = d.config ?? {};
    if (!d.name?.trim()) throw new AppError('Enter a name');
    if (!KINDS.includes(d.kind)) throw new AppError('Choose a promotion type');
    const okPct = (v: unknown) => Number(v) > 0 && Number(v) <= 100;
    if (d.kind === 'PERCENT' && !okPct(g.percent)) throw new AppError('Enter a percentage from 1 to 100');
    if (d.kind === 'FIXED_PRICE' && !(Number.isSafeInteger(g.price) && g.price >= 0)) throw new AppError('Enter a price');
    if (d.kind === 'N_PLUS_M' && !(g.buy >= 1 && g.free >= 1 && okPct(g.percent))) throw new AppError('Fill in how many to buy and how many are discounted');
    if (['CAROUSEL', 'RECEIPT_SUM', 'ITEM_COUNT_PRODUCT', 'ITEM_COUNT_CART'].includes(d.kind) && !tiersOk(g.tiers)) throw new AppError('Add at least one level');
    const row = { name: d.name.trim(), kind: d.kind, code: d.code?.trim() || null, starts_at: d.starts_at || null, ends_at: d.ends_at || null, active: d.active === false || d.active === 0 ? 0 : 1, shop_ids: JSON.stringify(d.shop_ids ?? []), product_ids: JSON.stringify(d.product_ids ?? []), category_ids: JSON.stringify(d.category_ids ?? []), config: JSON.stringify(g) };
    if (d.id) db.update('promos', d.id, row); else { d.id = id(); db.insert('promos', { id: d.id, ...row, created_at: now() }); }
    return c.json({ id: d.id });
  });
  app.post('/api/loyalty', async (c) => {
    must(me(c), 'marketing.manage'); const d = await body(c);
    if (!d.name?.trim()) throw new AppError('Enter a name');
    if (!['discount', 'cashback'].includes(d.kind)) throw new AppError('Choose discount or cashback');
    if (!tiersOk(d.tiers)) throw new AppError('Add at least one level');
    db.tx(() => {
      if (d.is_default) db.run('UPDATE loyalty SET is_default=0');
      const row = { name: d.name.trim(), kind: d.kind, tiers: JSON.stringify(d.tiers), is_default: d.is_default ? 1 : 0 };
      if (d.id) db.update('loyalty', d.id, row); else db.insert('loyalty', { id: id(), ...row });
    });
    return c.json({ ok: true });
  });
  app.get('/api/gift-cards', (c) => { must(me(c), 'marketing.manage'); return c.json(db.all('SELECT * FROM gift_cards ORDER BY created_at DESC, code LIMIT 2000')); });
  app.post('/api/gift-cards', async (c) => {
    must(me(c), 'marketing.manage'); const d = await body(c), n = core.int(d.count, 'How many', 1), amount = core.int(d.amount, 'Amount', 1);
    if (n > 500) throw new AppError('Create up to 500 cards at a time');
    db.tx(() => { for (let i = 0; i < n; i++) db.insert('gift_cards', { id: id(), code: `GC-${newToken().replace(/[^A-Za-z0-9]/g, '').slice(0, 10).toUpperCase()}`, amount, balance: amount, expires_at: d.expires_at || null, created_at: now() }); });
    return c.json({ ok: true });
  });
  app.get('/api/gift-cards/:code', (c) => { must(me(c), 'sales.sell'); const g = db.get('SELECT code,amount,balance,status,expires_at FROM gift_cards WHERE code=?', c.req.param('code')); if (!g) throw new AppError('Gift card not found', 404); return c.json(g); });
  app.post('/api/gift-cards/sell', async (c) => { core.sellGiftCard(db, me(c), await body(c)); return c.json({ ok: true }); });

  /* ── Reports ── */
  app.get('/api/dashboard', (c) => { must(me(c), 'reports.view'); return c.json(dashboard(db, range(c), can(me(c), 'products.cost'))); });
  app.get('/api/reports/:name', (c) => { must(me(c), 'reports.view'); return c.json(runReport(db, c.req.param('name'), range(c), can(me(c), 'products.cost'))); });

  /* ── Settings ── */
  app.get('/api/settings', (c) => {
    must(me(c), 'settings.manage');
    return c.json({
      company: db.setting('company'), receipt_footer: db.setting('receipt_footer'), vat: db.setting('vat'),
      // An owner who stopped being one is still named in old records here, but is managed at home.
      users: db.all(`SELECT u.id,u.name,u.login,u.role_id,u.shop_ids,u.active FROM users u JOIN roles r ON r.id=u.role_id ${home === db ? '' : 'WHERE r.is_owner=0 OR u.active=1'} ORDER BY u.rowid`).map((u) => ({ ...u, shop_ids: json(u.shop_ids), accounts: Object.fromEntries(db.all('SELECT payment_type_id, account FROM user_accounts WHERE user_id=?', u.id).map((a) => [a.payment_type_id, a.account])) })),
      roles: db.all('SELECT * FROM roles ORDER BY rowid').map((r) => ({ ...r, permissions: json(r.permissions) })),
      audit: db.all('SELECT a.*, u.name user FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 200'),
    });
  });
  app.post('/api/settings', async (c) => { must(me(c), 'settings.manage'); const d = await body(c); if (!d.company?.trim()) throw new AppError('Enter a company name'); if (d.vat !== undefined) db.setSetting('vat', String(core.vatRate(d.vat) ?? '')); db.setSetting('company', d.company.trim()); db.setSetting('receipt_footer', String(d.receipt_footer ?? '')); return c.json({ ok: true }); });
  app.post('/api/shops', async (c) => {
    must(me(c), 'settings.manage'); const d = await body(c);
    if (!d.id) return c.json({ id: core.createShop(db, d) });
    if (!d.name?.trim()) throw new AppError('Enter a shop name');
    db.update('shops', d.id, { name: d.name.trim(), address: d.address ?? '', phone: d.phone ?? '', area: Number(d.area) || 0 });
    return c.json({ id: d.id });
  });
  app.post('/api/roles', async (c) => {
    must(me(c), 'settings.manage'); const d = await body(c), perms = (d.permissions ?? []).filter((p: string) => ALL_PERMISSIONS.includes(p));
    if (!d.name?.trim()) throw new AppError('Enter a name');
    if (!me(c).is_owner && perms.some((p: string) => !can(me(c), p))) throw new AppError('You cannot give rights you do not have', 403);
    if (d.id && db.get('SELECT is_owner FROM roles WHERE id=?', d.id)?.is_owner) throw new AppError('The owner role always has every right', 409);
    const row = { name: d.name.trim(), permissions: JSON.stringify(perms) };
    if (d.id) db.update('roles', d.id, row); else db.insert('roles', { id: id(), ...row });
    db.audit(me(c).id, 'role.save', row.name);
    return c.json({ ok: true });
  });
  app.post('/api/users', async (c) => {
    const u = me(c); must(u, 'settings.manage'); const d = await body(c);
    if (!d.name?.trim() || !d.login?.trim()) throw new AppError('Enter a name and a login');
    const role = db.get('SELECT * FROM roles WHERE id=?', d.role_id ?? ''); if (!role) throw new AppError('Choose a role');
    const old = d.id ? db.get('SELECT u.*, r.is_owner FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?', d.id) : null;
    if ((role.is_owner || old?.is_owner) && !u.is_owner) throw new AppError('Only an owner can do this', 403);
    if (d.id && !old) throw new AppError('Not found', 404);
    if (old?.is_owner && !role.is_owner && home !== db) throw new AppError('An owner works in both divisions. Change this role in Garmin.', 409);
    // An owner's account is kept at home and copied from there, whichever division it is edited in.
    const at = role.is_owner ? home : db, there = old && at.get('SELECT id FROM users WHERE id=?', old.id);
    if ([db, ...peers].some((x) => x.get('SELECT 1 FROM users WHERE login=? AND id<>?', d.login.trim(), d.id ?? ''))) throw new AppError('This login is taken', 409);
    if ((!old || d.password) && String(d.password ?? '').length < 8) throw new AppError('The password needs at least 8 characters');
    const row: Row = { name: d.name.trim(), login: d.login.trim(), role_id: at === db ? role.id : at.get('SELECT id FROM roles WHERE is_owner=1')!.id, shop_ids: JSON.stringify(d.shop_ids ?? []), active: d.active === false || d.active === 0 ? 0 : 1 };
    if (d.password) row.pass = hashPassword(d.password);
    at.tx(() => {
      const uid = old?.id ?? id();
      if (there) at.update('users', there.id, row); else at.insert('users', { id: uid, pass: old?.pass, ...row, created_at: old?.created_at ?? now() });
      if (!at.get('SELECT 1 FROM users u JOIN roles r ON r.id=u.role_id WHERE r.is_owner=1 AND u.active=1')) throw new AppError('There must be at least one active owner', 409);
      if (old && (d.password || !row.active)) at.run('DELETE FROM sessions WHERE user_id=?', old.id);
      if (at === db) {
        for (const [type, v] of Object.entries(d.accounts ?? {})) {
          if (!db.get('SELECT 1 FROM payment_types WHERE id=?', type)) throw new AppError('Choose a payment type');
          const account = String(v ?? '').trim().slice(0, 50);
          if (account) db.run('INSERT INTO user_accounts(user_id,payment_type_id,account) VALUES(?,?,?) ON CONFLICT DO UPDATE SET account=excluded.account', uid, type, account);
          else db.run('DELETE FROM user_accounts WHERE user_id=? AND payment_type_id=?', uid, type);
        }
        if (!old && division === 'primus') core.sellerAccounts(db, uid);
      }
      db.audit(u.id, 'user.save', row.login);
    });
    onUsers?.();
    return c.json({ ok: true });
  });
  // Only an account that was never used for work. Otherwise old records would lose the name of who made them.
  app.delete('/api/users/:id', (c) => {
    const u = me(c); must(u, 'settings.manage'); const x = c.req.param('id');
    const old = db.get('SELECT u.name, u.login, r.is_owner FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?', x);
    if (!old) throw new AppError('Not found', 404);
    if (old.is_owner && !u.is_owner) throw new AppError('Only an owner can do this', 403);
    if (x === u.id) throw new AppError('You cannot delete your own account', 409);
    // An owner, or someone who was one, is written in both divisions.
    const all = [db, ...peers];
    if (all.some((at) => core.hasWorked(at, x))) throw new AppError('This employee has records in the system and cannot be deleted. Switch the account off instead.', 409);
    for (const at of all) at.tx(() => {
      for (const table of ['sessions', 'notice_reads']) at.run(`DELETE FROM ${table} WHERE user_id=?`, x);
      at.run('DELETE FROM users WHERE id=?', x);
    });
    db.audit(u.id, 'user.delete', `${old.name} (${old.login})`);
    return c.json({ ok: true });
  });

  /* ── SAP ── */
  const CODES: Record<string, string[]> = { products: ['sap_code'], shops: ['sap_code', 'sap_customer'], cashboxes: ['sap_account'], payment_types: ['sap_account'], suppliers: ['sap_code'], fin_categories: ['sap_account'] };
  const manage = (c: Context<Env>) => { must(me(c), 'settings.manage'); return me(c); };
  app.get('/api/sap', (c) => {
    manage(c);
    const n = (s: string) => db.get('SELECT COUNT(*) n FROM sap_queue WHERE status=?', s)!.n;
    return c.json({
      on: sap.on, connected: !!sap.client, practice: sap.practice, last: db.setting('sap_last'), config: sapConfig(db), vat: [...new Set([db.setting('vat'), ...db.all('SELECT DISTINCT vat FROM products WHERE vat IS NOT NULL').map((x) => String(x.vat))].filter((x) => x !== ''))],
      counts: { waiting: n('waiting'), failed: n('failed'), done: n('done'), skipped: n('skipped') },
      queue: db.all("SELECT q.id, q.kind, q.label, q.status, q.error, q.sap_num, q.created_at, q.sent_at, q.next_at, s.name shop, u.name user FROM sap_queue q LEFT JOIN shops s ON s.id=q.shop_id LEFT JOIN users u ON u.id=q.user_id ORDER BY q.status='failed' DESC, q.status='waiting' DESC, q.id DESC LIMIT 500"),
    });
  });
  app.get('/api/sap/codes', (c) => {
    manage(c);
    return c.json({
      products: db.all("SELECT id, name, sku, barcode, sap_code FROM products WHERE archived=0 AND is_variative=0 ORDER BY COALESCE(sap_code,'')<>'', name"), shops: db.all('SELECT id, name, sap_code, sap_customer FROM shops ORDER BY rowid'),
      cashboxes: db.all('SELECT b.id, b.name, b.sap_account, s.name shop FROM cashboxes b JOIN shops s ON s.id=b.shop_id ORDER BY b.rowid'), payment_types: db.all('SELECT id, name, sap_account FROM payment_types ORDER BY sort'),
      suppliers: db.all('SELECT id, name, sap_code FROM suppliers ORDER BY name'), fin_categories: db.all('SELECT id, name, kind, sap_account FROM fin_categories ORDER BY kind, name'),
    });
  });
  app.post('/api/sap/codes', async (c) => {
    const u = manage(c), d = await body(c), fields = Object.hasOwn(CODES, d.table) ? CODES[d.table] : null;
    if (!fields || !db.get(`SELECT 1 FROM ${d.table} WHERE id=?`, d.id ?? '')) throw new AppError('Not found', 404);
    const row = Object.fromEntries(fields.filter((f) => d[f] !== undefined).map((f) => [f, String(d[f] ?? '').trim().slice(0, 50) || null]));
    if (d.table === 'products' && row.sap_code && db.get('SELECT 1 FROM products WHERE sap_code=? AND id<>?', row.sap_code, d.id)) throw new AppError('Another product already has this SAP code', 409);
    db.update(d.table, d.id, row); db.audit(u.id, 'sap.codes', d.table);
    return c.json({ ok: true });
  });
  app.post('/api/sap/config', async (c) => {
    const u = manage(c), d = await body(c), text = (v: unknown) => String(v ?? '').trim().slice(0, 50);
    if (d.on === true) sap.need();
    db.tx(() => {
      if (d.config) db.setSetting('sap_config', JSON.stringify({ walkin: text(d.config.walkin), pricelist: core.int(d.config.pricelist ?? 1, 'Price list', 1), vat: Object.fromEntries(Object.entries(d.config.vat ?? {}).map(([k, v]) => [k, text(v)])), accounts: Object.fromEntries(ACCOUNTS.map((k) => [k, text(d.config.accounts?.[k])])) }));
      if (typeof d.on === 'boolean' && d.on !== sap.on) { db.setSetting('sap_on', d.on ? '1' : '0'); db.audit(u.id, d.on ? 'sap.on' : 'sap.off'); }
    });
    return c.json({ ok: true });
  });
  app.post('/api/sap/send', async (c) => {
    manage(c); sap.need(); const d = await body(c);
    db.run(`UPDATE sap_queue SET status='waiting', next_at=NULL WHERE status IN('failed','waiting')${d.id ? ' AND id=?' : ''}`, ...(d.id ? [d.id] : []));
    // A long queue goes on in the background; the page shows how far it is.
    await Promise.race([sap.drain(), new Promise((r) => setTimeout(r, 8000))]);
    return c.json({ ok: true });
  });
  app.post('/api/sap/skip', async (c) => {
    const u = manage(c), d = await body(c), x = db.get("SELECT * FROM sap_queue WHERE id=? AND status='failed'", d.id ?? '');
    if (!x) throw new AppError('Not found', 404);
    db.update('sap_queue', x.id, { status: 'skipped', next_at: null }); db.audit(u.id, 'sap.skip', x.label);
    return c.json({ ok: true });
  });
  app.post('/api/sap/check', async (c) => { manage(c); return c.json(await sap.check()); });
  app.post('/api/sap/pull', async (c) => c.json(await sap.pull(manage(c))));
  app.post('/api/sap/numbers', async (c) => c.json(await sap.pullNumbers(manage(c))));
  app.post('/api/sap/compare', async (c) => { manage(c); return c.json(await sap.compare()); });

  app.all('/api/*', () => { throw new AppError('Not found', 404); });
  return app;
}
