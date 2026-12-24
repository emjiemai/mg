// Server calls, the offline store, and formatting.
export type Any = Record<string, any>;

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
  /** No answer from the server at all. */
  get offline() { return this.status === 0; }
}
/* ── Garmin or Primus: chosen once for this tab, and sent with every request ── */
let division = (typeof localStorage === 'undefined' ? null : localStorage.getItem('division')) ?? 'garmin';
export const setDivision = (d: string) => { division = d; localStorage.setItem('division', d); };
export const currentDivision = () => division;
/** The address of a picture or file, which cannot send a header. */
export const link = (path: string) => `/api${path}?division=${division}`;

async function call(method: string, path: string, body?: unknown, at = division): Promise<any> {
  let r: Response;
  try {
    r = await fetch(`/api${path}`, { method, headers: { 'x-division': at, ...(method === 'GET' ? {} : { 'content-type': 'application/json' }) }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}), signal: AbortSignal.timeout(path.startsWith('/sap/') ? 180_000 : 20_000) });
  } catch { throw new ApiError('No connection to the server', 0); }
  const data = await r.json().catch(() => null);
  // The session ended: the app shows the sign-in page. The open receipt and unsent sales stay on the device.
  if (r.status === 401 && data && path !== '/login') dispatchEvent(new Event('signed-out'));
  if (!r.ok) throw new ApiError(data?.error ?? 'Something went wrong on the server', data ? r.status : r.status >= 502 && r.status <= 504 ? 0 : r.status);
  return data;
}
export const get = (p: string) => call('GET', p);
export const post = (p: string, b?: unknown) => call('POST', p, b);
export const del = (p: string) => call('DELETE', p);
export const qs = (o: Any) => { const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null) as any).toString(); return s ? `?${s}` : ''; };

/* ── Small key-value store that survives restarts ── */
let dbp: Promise<IDBDatabase> | null = null;
const idb = () => (dbp ??= new Promise((ok, no) => { const r = indexedDB.open('mg', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }));
async function kv<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await idb();
  return new Promise((ok, no) => { const tx = d.transaction('kv', mode), r = fn(tx.objectStore('kv')); tx.oncomplete = () => ok(r.result as T); tx.onerror = tx.onabort = () => no(tx.error); });
}
export const load = <T,>(k: string) => kv<T | undefined>('readonly', (s) => s.get(k));
export const store = (k: string, v: unknown) => kv<void>('readwrite', (s) => s.put(v, k));
const drop = (k: string) => kv<void>('readwrite', (s) => s.delete(k));
const allKeys = () => kv<string[]>('readonly', (s) => s.getAllKeys());

/* ── Sales waiting to be sent. Each has its own key, so two tabs cannot overwrite each other. ── */
export type Queued = { sale: Any; user_id: string; total: number; error?: string; division?: string };
/** A sale goes to the division it was made in, even if the owner has switched since. Older ones are Garmin's. */
export const enqueue = (q: Queued) => store(`sale:${q.sale.client_ref}`, { ...q, division: q.division ?? division });
export async function queued(): Promise<Queued[]> {
  const keys = (await allKeys()).filter((k) => String(k).startsWith('sale:'));
  const list = (await Promise.all(keys.map((k) => load<Queued>(k)))).filter(Boolean) as Queued[];
  return list.sort((a, b) => a.sale.offline.at.localeCompare(b.sale.offline.at));
}
let sending = false;
/** Sends waiting sales. The server ignores a receipt it already has, so a retry is always safe. */
export async function flush(userId: string): Promise<number> {
  if (sending) return 0;
  sending = true; let n = 0;
  try {
    for (const q of await queued()) {
      if (q.user_id !== userId) continue;
      try { await call('POST', '/sales', q.sale, q.division ?? 'garmin'); await drop(`sale:${q.sale.client_ref}`); n++; }
      catch (e) { if (!(e instanceof ApiError) || e.offline || e.status === 401) break; await enqueue({ ...q, division: q.division ?? 'garmin', error: e.message }); }
    }
  } finally { sending = false; }
  return n;
}

/* ── Formatting ── */
const nf = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
export const num = (n: unknown) => (n == null || n === '' || Number.isNaN(Number(n)) ? '—' : nf.format(Number(n)).replace(/[\u00a0\u202f]/g, '\u00a0'));
export const localDay = (t = Date.now()) => new Date(t + 5 * 3_600_000).toISOString().slice(0, 10);
export const dateTime = (iso?: string | null) => { if (!iso) return '—'; const s = new Date(Date.parse(iso) + 5 * 3_600_000).toISOString(); return `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}\u00a0${s.slice(11, 16)}`; };
export const day = (iso?: string | null) => (iso ? (iso.length > 10 ? dateTime(iso).slice(0, 10) : iso.split('-').reverse().join('.')) : '—');
export const q3 = (n: number) => Math.round(n * 1000) / 1000;
export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join(''));

/* ── EAN-13 bars, as a string of 95 ones and zeros ── */
export function ean13(code: string): string | null {
  if (!/^\d{13}$/.test(code)) return null;
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const flip = (s: string) => s.replace(/./g, (c) => (c === '1' ? '0' : '1')), rev = (s: string) => [...s].reverse().join('');
  const par = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'][Number(code[0])];
  const left = [...code.slice(1, 7)].map((d, i) => (par[i] === 'L' ? L[Number(d)] : rev(flip(L[Number(d)])))).join('');
  return `101${left}01010${[...code.slice(7)].map((d) => flip(L[Number(d)])).join('')}101`;
}

/* ── Product photos: made smaller on the device before they are sent ── */
export type NewPhoto = { full: string; thumb: string };
export async function readPhoto(f: File): Promise<NewPhoto> {
  const img = await createImageBitmap(f).catch(() => { throw new ApiError('This is not a photo', 400); });
  const make = (max: number, q: number) => {
    const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas'), g = c.getContext('2d')!;
    c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q).split(',')[1]!;
  };
  return { full: make(1200, 0.82), thumb: make(240, 0.75) };
}

/** A passport or ID copy: a PDF as it is, a photo made smaller but still readable. */
export async function readDocument(f: File): Promise<{ name: string; data: string }> {
  if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
    if (f.size > 5_000_000) throw new ApiError('The file is too large', 400);
    const url = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f); });
    return { name: f.name, data: url.slice(url.indexOf(',') + 1) };
  }
  const img = await createImageBitmap(f).catch(() => { throw new ApiError('Choose a photo or a PDF', 400); });
  const k = Math.min(1, 2000 / Math.max(img.width, img.height)), c = document.createElement('canvas'), g = c.getContext('2d')!;
  c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  return { name: f.name, data: c.toDataURL('image/jpeg', 0.85).split(',')[1]! };
}
