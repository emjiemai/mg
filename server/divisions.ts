// Garmin and Primus behind one address. Each has its own database, so no query can mix them; this file only decides which one answers.
import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { COOKIE, createApp, sessionUser } from './app.ts';
import { AppError, type Db } from './db.ts';
import { mirrorOwners, openDivision } from './core.ts';
import { DIVISIONS, isDivision, type Division } from '../shared/divisions.ts';
import type { Sap } from './sap.ts';

type Options = { setupCode?: string; saps?: Partial<Record<Division, Sap>>; report?: (text: string) => Promise<void> };

export function createDivisions(dbs: Record<Division, Db>, { setupCode, saps = {}, report }: Options = {}) {
  const { garmin, primus } = dbs, app = new Hono();
  const make = (id: Division) => createApp(dbs[id], { setupCode, sap: saps[id], report, division: id, home: garmin, peers: Object.values(dbs).filter((d) => d !== dbs[id]), onUsers: () => mirrorOwners(garmin, primus) });
  const apps: Record<Division, ReturnType<typeof createApp>> = { garmin: make('garmin'), primus: make('primus') };
  openDivision(primus, garmin, 'Primus');

  /** What the signed-in person may open: an owner both, everyone else the one they work in. The first is where their account is. */
  const allowed = (c: Context): Division[] => {
    const token = getCookie(c, COOKIE), u = sessionUser(garmin, token);
    return u ? (u.is_owner ? DIVISIONS.map((d) => d.id) : ['garmin']) : sessionUser(primus, token) ? ['primus'] : [];
  };
  const pass = (c: Context, id: Division) => apps[id].fetch(c.req.raw);

  app.onError((e, c) => {
    if (e instanceof AppError) return c.json({ error: e.message }, e.status as any);
    console.error(e);
    return c.json({ error: 'Something went wrong on the server' }, 500);
  });
  app.get('/api/state', async (c) => {
    const mine = allowed(c), r = await pass(c, mine[0] ?? 'garmin');
    c.header('Cache-Control', 'no-store');
    return c.json({ ...((await r.json()) as object), divisions: mine }, r.status as any);
  });
  app.post('/api/setup', async (c) => { const r = await pass(c, 'garmin'); if (r.ok) openDivision(primus, garmin, 'Primus'); return r; });
  // One sign-in page for everyone. A login is used only once in the whole system, so it says where the person works.
  app.post('/api/login', async (c) => {
    const d = (await c.req.raw.clone().json().catch(() => null)) as { login?: unknown } | null, login = String(d?.login ?? '').trim();
    const at = (db: Db) => !!db.get('SELECT 1 FROM users WHERE login=?', login);
    return pass(c, !at(garmin) && at(primus) ? 'primus' : 'garmin');
  });
  app.all('/api/*', (c) => {
    const mine = allowed(c), path = c.req.path;
    // A person has one account and one session, whichever division is on screen.
    if (path === '/api/logout' || path === '/api/account' || path.startsWith('/api/account/')) return pass(c, mine[0] ?? 'garmin');
    // Links and pictures cannot send a header, so they carry the division in the address.
    const want = c.req.header('x-division') || c.req.query('division');
    if (want && !isDivision(want)) throw new AppError('Not found', 404);
    if (want && mine.length && !mine.includes(want as Division)) throw new AppError('You do not have permission for this', 403);
    return pass(c, (want as Division) || mine[0] || 'garmin');
  });
  return app;
}
