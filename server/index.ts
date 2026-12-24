import { serve, getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { secureHeaders } from 'hono/secure-headers';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Db } from './db.ts';
import { createDivisions } from './divisions.ts';
import { companyPayments, threeRoles } from './core.ts';
import { loginFromEnv, Sap, SapClient } from './sap.ts';
import { practiceItems, practiceNumbers, practiceSap } from './sap-practice.ts';

const root = resolve(import.meta.dirname, '..');
const dev = process.argv.includes('--dev'), demo = process.argv.includes('--demo');
const port = Number(process.env.PORT) || 4173;
// Only this computer can connect unless HOST is set, for example HOST=0.0.0.0 for the shop network.
// Render sets RENDER. Its containers are reachable only on 0.0.0.0.
const online = !!process.env.RENDER, hostname = process.env.HOST || (online ? '0.0.0.0' : '127.0.0.1');
if (online && (!process.env.DB_FILE || !process.env.SETUP_CODE)) {
  console.error('Set DB_FILE to a file on a persistent disk, or every restart deletes the data. Set SETUP_CODE, or a stranger could create the owner account first.');
  process.exit(1);
}
const file = resolve(root, process.env.DB_FILE || (demo ? 'data/demo.db' : 'data/shop.db'));
// Garmin is the file there always was. Primus lies next to it, on the same disk.
const file2 = resolve(dirname(file), demo ? 'demo-primus.db' : 'primus.db');
if (file2 === file) { console.error('DB_FILE is the Garmin file and cannot be called primus.db.'); process.exit(1); }
const db = new Db(file), primus = new Db(file2), login = loginFromEnv(), login2 = loginFromEnv(process.env, 'PRIMUS_');
// Data made before the company's payment types were built in. A new shop gets them when it is set up.
for (const d of [db, primus]) { if (d.get('SELECT 1 FROM payment_types')) companyPayments(d); threeRoles(d); }
// The demo talks to a pretend SAP, so nothing from it can reach a real one.
const sap = demo ? new Sap(db, new SapClient({ url: 'http://practice.invalid', company: 'DEMO', user: 'demo', password: 'demo' }, practiceSap(practiceItems(db), null, practiceNumbers(practiceItems(db))).http), true) : new Sap(db, login && new SapClient(login));
// Reports from the "Report to developer" button go to a Telegram chat, when one is set up.
const { REPORT_BOT_TOKEN: bot, REPORT_CHAT_ID: chat } = process.env;
const report = bot && chat ? async (text: string) => {
  const r = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Telegram answered ${r.status}`);
} : undefined;
const sap2 = new Sap(primus, demo || !login2 ? null : new SapClient(login2));
const app = createDivisions({ garmin: db, primus }, { setupCode: process.env.SETUP_CODE, saps: { garmin: sap, primus: sap2 }, report });
setInterval(() => { for (const s of [sap, sap2]) void s.drain().catch(console.error); }, 5000).unref();
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => { try { db.raw.close(); primus.raw.close(); } finally { process.exit(0); } });
app.use('*', secureHeaders({ xFrameOptions: 'DENY', referrerPolicy: 'same-origin', strictTransportSecurity: online ? 'max-age=15552000' : false }));
const ready = () => console.log(`EMG pos: http://${hostname === '0.0.0.0' ? 'localhost' : hostname}:${port}  (data: ${file})`);

if (dev) {
  const vite = await (await import('vite')).createServer({ root, server: { middlewareMode: true, hmr: { port: port + 1 } }, appType: 'spa' });
  const api = getRequestListener(app.fetch);
  createServer((req, res) => { if (req.url?.startsWith('/api/')) api(req, res); else vite.middlewares(req, res); }).listen(port, hostname, ready);
} else {
  const dist = resolve(root, 'dist');
  if (!existsSync(resolve(dist, 'index.html'))) { console.error('Run "npm run build" first.'); process.exit(1); }
  process.chdir(root);
  app.use('/assets/*', async (c, next) => { await next(); if (c.res.ok) c.res.headers.set('Cache-Control', 'public, max-age=31536000, immutable'); });
  app.use('*', async (c, next) => { await next(); if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-cache'); });
  app.use('*', serveStatic({ root: './dist' }));
  app.get('*', (c) => c.html(readFileSync(resolve(dist, 'index.html'), 'utf8')));
  serve({ fetch: app.fetch, port, hostname }, ready);
}
