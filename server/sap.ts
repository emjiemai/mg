// Sends what employees record in EMG pos to SAP Business One (Service Layer) and brings products and prices back.
// core.ts puts work in sap_queue inside the same transaction as the sale, so nothing is lost while SAP is away.
import { AppError, now, type Db, type Row } from './db.ts';
import { localDay } from './reports.ts';
import { ACCOUNT_OF, BY_HAND, minusLots, readLots, saveProduct, takeLots, type Lot, type User } from './core.ts';

/* ───────── Settings ───────── */

/** Accounts that do not belong to one till or payment type. */
export const ACCOUNTS = ['cashback', 'gift', 'clearing', 'collection', 'shift', 'stock'] as const;
const ACCOUNT_NAMES: Record<(typeof ACCOUNTS)[number], string> = { cashback: 'Cashback', gift: 'Gift cards', clearing: 'Exchanges', collection: 'Cash collected', shift: 'Shift difference', stock: 'Stock differences' };
export type SapConfig = { walkin: string; pricelist: number; vat: Record<string, string>; accounts: Partial<Record<(typeof ACCOUNTS)[number], string>> };
export const sapConfig = (db: Db): SapConfig => ({ walkin: '', pricelist: 1, vat: {}, accounts: {}, ...JSON.parse(db.setting('sap_config', '{}')) });

/* ───────── Connection ───────── */

export type Login = { url: string; company: string; user: string; password: string };
/** The connection data lives only in the server settings, so it is never in a backup or on a screen. */
export const loginFromEnv = (e = process.env, prefix = ''): Login | null => {
  const [url, company, user, password] = ['URL', 'COMPANY', 'USER', 'PASSWORD'].map((k) => e[`${prefix}SAP_${k}`]);
  return url && company && user && password ? { url: url.replace(/\/+$/, ''), company, user, password } : null;
};

/** SAP gave no usable answer. The work stays in the queue and is tried again. */
export class SapAway extends Error {}
/** SAP answered "no". A person has to look at it. */
export class SapRefused extends Error { status: number; constructor(m: string, status: number) { super(m); this.status = status; } }

export class SapClient {
  private login: Login; private http: typeof fetch; private cookie = '';
  constructor(login: Login, http: typeof fetch = fetch) { this.login = login; this.http = http; }

  private async send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    try {
      return await this.http(path.startsWith('http') ? path : `${this.login.url}/b1s/v2/${path}`, {
        method, headers: { 'content-type': 'application/json', cookie: this.cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(40_000), redirect: 'error',
      });
    } catch (e) { throw new SapAway(String((e as any)?.cause?.code ?? (e as Error).message)); }
  }
  private async signIn() {
    this.cookie = '';
    const r = await this.send('POST', 'Login', { CompanyDB: this.login.company, UserName: this.login.user, Password: this.login.password });
    if (!r.ok) throw new SapAway(`SAP sign-in failed: ${await message(r)}`);
    this.cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  }
  private async call(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Response> {
    if (!this.cookie) await this.signIn();
    let r = await this.send(method, path, body, headers);
    // The session ends after a while without work. SAP did nothing with this request, so it is safe to repeat.
    if (r.status === 401) { await this.signIn(); r = await this.send(method, path, body, headers); }
    if (r.ok) return r;
    const m = await message(r);
    if (r.status === 401 || r.status === 408 || r.status === 429 || r.status >= 502) throw new SapAway(m);
    throw new SapRefused(m, r.status);
  }
  async post(entity: string, body: unknown): Promise<Row> { return (await this.call('POST', entity, body)).json() as Promise<Row>; }
  async one(path: string): Promise<Row | null> {
    try { return (await (await this.call('GET', path)).json()) as Row; } catch (e) { if (e instanceof SapRefused && e.status === 404) return null; throw e; }
  }
  list(entity: string, q: Record<string, string>): Promise<Row[]> { return this.pages(`${entity}?${Object.entries(q).map(([k, v]) => `$${k}=${encodeURIComponent(v)}`).join('&')}`, 100); }
  /** Runs a read-only query kept in SAP under this code, and saves it there the first time. */
  async query([code, text]: readonly [string, string], params: Record<string, string> = {}): Promise<Row[]> {
    const run = () => this.pages(`SQLQueries('${code}')/List?${Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(quoted(v))}`).join('&')}`, 1000);
    try { return await run(); } catch (e) { if (!(e instanceof SapRefused) || e.status !== 404) throw e; }
    await this.post('SQLQueries', { SqlCode: code, SqlName: code, SqlText: text });
    return run();
  }
  private async pages(first: string, size: number): Promise<Row[]> {
    const out: Row[] = [];
    let path: string | null = first;
    for (let page = 0; path && page < 2000; page++) {
      const d = (await (await this.call('GET', path, undefined, { Prefer: `odata.maxpagesize=${size}` })).json()) as Row;
      out.push(...(d.value ?? []));
      const next: string | undefined = d['@odata.nextLink'] ?? d['odata.nextLink'];
      // Only the page address is taken from the answer: requests never go to another server.
      path = next ? next.replace(/^.*\/b1s\/v\d\//, '').replace(/^\/+/, '') : null;
      if (path?.startsWith('http')) throw new SapAway('SAP sent an unexpected address');
    }
    return out;
  }
  async metadata(): Promise<string> { return (await this.call('GET', '$metadata')).text(); }
}
async function message(r: Response): Promise<string> {
  const text = await r.text().catch(() => '');
  try { const e = JSON.parse(text).error, m = e.message?.value ?? e.message; return `${m}${e.code ? ` (${e.code})` : ''}`; } catch { return `HTTP ${r.status}`; }
}

/** What is in stock by number. SAP has no ready list of this, so it is asked with queries on tables that its Service Layer opens by default. */
const inStock = (qty: string, master: string) => `select t1.AbsEntry, t1.ItemCode, t1.WhsCode, t1.Quantity, t2.DistNumber from ${qty} t1 inner join ${master} t2 on t1.ItemCode = t2.ItemCode and t1.SysNumber = t2.SysNumber where t1.Quantity > 0 order by t1.AbsEntry`;
export const QUERIES = {
  serials: ['EMGPOS_SERIALS', inStock('OSRQ', 'OSRN')], batches: ['EMGPOS_BATCHES', inStock('OBTQ', 'OBTN')],
  serial: ['EMGPOS_SERIAL', 'select SysNumber, DistNumber from OSRN where ItemCode = :item and DistNumber = :code order by SysNumber'],
} as const;

/** Everything EMG pos relies on, checked against the field list of the real SAP server. */
const FIELDS: Record<string, string[]> = {
  Document: ['CardCode', 'DocDate', 'DocDueDate', 'TaxDate', 'NumAtCard', 'Comments', 'DocumentLines', 'DocEntry', 'DocNum', 'DocTotal'],
  DocumentLine: ['ItemCode', 'Quantity', 'WarehouseCode', 'PriceAfterVAT', 'UnitPrice', 'VatGroup', 'AccountCode', 'BatchNumbers', 'SerialNumbers'],
  Payment: ['DocType', 'CardCode', 'DocDate', 'Remarks', 'CashSum', 'CashAccount', 'TransferSum', 'TransferAccount', 'TransferDate', 'PaymentInvoices', 'DocEntry', 'DocNum'],
  PaymentInvoice: ['DocEntry', 'SumApplied', 'InvoiceType'],
  JournalEntry: ['Memo', 'ReferenceDate', 'DueDate', 'TaxDate', 'JournalEntryLines', 'JdtNum'],
  JournalEntryLine: ['AccountCode', 'Debit', 'Credit'],
  StockTransfer: ['DocDate', 'FromWarehouse', 'ToWarehouse', 'Comments', 'StockTransferLines', 'DocEntry', 'DocNum'],
  StockTransferLine: ['ItemCode', 'Quantity', 'WarehouseCode', 'FromWarehouseCode', 'BatchNumbers', 'SerialNumbers'],
  BusinessPartner: ['CardCode', 'CardName', 'CardType', 'Phone1'],
  Item: ['ItemCode', 'ItemName', 'BarCode', 'Valid', 'SalesItem', 'ItemPrices', 'ItemWarehouseInfoCollection', 'ManageSerialNumbers', 'ManageBatchNumbers'],
};
export function missingFields(xml: string): string[] {
  const out: string[] = [];
  for (const [type, fields] of Object.entries(FIELDS)) {
    const body = new RegExp(`<(?:EntityType|ComplexType)[^>]*\\bName="${type}"[^>]*>([\\s\\S]*?)</(?:EntityType|ComplexType)>`).exec(xml)?.[1];
    if (body === undefined) out.push(type);
    else for (const f of fields) if (!body.includes(`Name="${f}"`)) out.push(`${type}.${f}`);
  }
  return out;
}

/* ───────── Turning EMG pos records into SAP documents ───────── */

const quoted = (s: string) => `'${s.replaceAll("'", "''")}'`;
const code = (v: unknown, what: string, name: string): string => { const s = String(v ?? '').trim(); if (!s) throw new AppError(`No SAP code for ${what}: ${name}`); return s; };
type Step = { trying?: boolean; entry?: number; num?: number; total?: number };
type Target = { entity: string; find: string; num: string; entry: string };
const DOC = (entity: string): Target => ({ entity, find: 'NumAtCard', entry: 'DocEntry', num: 'DocNum' });
const STOCK = (entity: string): Target => ({ entity, find: 'Comments', entry: 'DocEntry', num: 'DocNum' });
const PAY = (entity: string): Target => ({ entity, find: 'Remarks', entry: 'DocEntry', num: 'DocNum' });
const JOURNAL: Target = { entity: 'JournalEntries', find: 'Memo', entry: 'JdtNum', num: 'JdtNum' };
/** Another record has to reach SAP first. */
class Later extends Error {}

class Job {
  steps: Record<string, Step>; private db: Db; private sap: SapClient; private row: Row; cfg: SapConfig;
  constructor(db: Db, sap: SapClient, row: Row) { this.db = db; this.sap = sap; this.row = row; this.steps = JSON.parse(row.steps); this.cfg = sapConfig(db); }
  private keep() { this.db.update('sap_queue', this.row.id, { steps: JSON.stringify(this.steps) }); }
  ref(step: string) { return `MG-${this.row.id}-${String(this.row.ref_id).slice(0, 8)}-${step}`; }

  /** Creates one SAP document exactly once. If an earlier attempt broke off, SAP is asked first whether it already has it. */
  async make(step: string, to: Target, body: Row): Promise<Step> {
    const s = this.steps[step], ref = this.ref(step);
    if (s?.entry) return s;
    let got = s?.trying ? (await this.sap.list(to.entity, { filter: `${to.find} eq ${quoted(ref)}`, ...(to.entity === 'JournalEntries' ? {} : { select: `${to.entry},${to.num}${to.find === 'NumAtCard' ? ',DocTotal' : ''}` }) }))[0] : undefined;
    if (!got) {
      this.steps[step] = { trying: true }; this.keep();
      try { got = await this.sap.post(to.entity, { ...body, [to.find]: ref }); }
      catch (e) { if (e instanceof SapRefused && e.status < 500) { delete this.steps[step]; this.keep(); } throw e; }
    }
    this.steps[step] = { entry: got[to.entry], num: got[to.num], ...(got.DocTotal === undefined ? {} : { total: got.DocTotal }) }; this.keep();
    return this.steps[step]!;
  }

  shop(id: string) { const s = this.db.get('SELECT * FROM shops WHERE id=?', id)!; return { ...s, whs: code(s.sap_code, 'shop', s.name) } as Row; }
  item(id: string) { const p = this.db.get('SELECT * FROM products WHERE id=?', id)!; return code(p.sap_code, 'product', p.name); }
  /** The serial or batch numbers of a line. Without any, the line stays as it is, and SAP refuses it if the item needs them. A unit SAP already knows is named by SAP's own number as well: it demands that for goods going out. */
  async numbers(product: string, lots: unknown, way: 'new' | 'out' | 'back'): Promise<Row> {
    const l = readLots(lots);
    if (!l.length) return {};
    const p = this.db.get('SELECT * FROM products WHERE id=?', product)!;
    if (p.series !== 1) return { BatchNumbers: l.map((x) => ({ BatchNumber: x.code, Quantity: x.qty })) };
    const SerialNumbers: Row[] = [];
    for (const x of l) {
      const own = way === 'new' ? undefined : (await this.sap.query(QUERIES.serial, { item: this.item(product), code: x.code })).at(-1)?.SysNumber;
      if (own === undefined && way === 'out') throw new AppError(`SAP has no serial number ${x.code}: ${p.name}`);
      SerialNumbers.push({ InternalSerialNumber: x.code, ...(own === undefined ? {} : { SystemSerialNumber: own }), Quantity: 1 });
    }
    return { SerialNumbers };
  }
  /** Adds the numbers to lines made from the same records. */
  async withNumbers(lines: Row[], from: Row[], lots: (i: Row) => unknown, way: 'new' | 'out' | 'back'): Promise<Row[]> {
    const out: Row[] = [];
    for (const [n, line] of lines.entries()) out.push({ ...line, ...(await this.numbers(from[n]!.product_id, lots(from[n]!), way)) });
    return out;
  }
  account(k: (typeof ACCOUNTS)[number]) { return code(this.cfg.accounts[k], 'account', ACCOUNT_NAMES[k]); }
  /** Where money of this kind lies: a seller or a branch can have its own cash accounts, cards share one. */
  money(cashbox: string, type: string, user: string): { cash: boolean; account: string } {
    const x = this.db.get(`SELECT p.name, p.is_cash, ${ACCOUNT_OF} account FROM payment_types p, cashboxes b, (SELECT ? user_id) x WHERE p.id=? AND b.id=?`, user, type, cashbox)!;
    return { cash: !!x.is_cash, account: code(x.account, 'payment type', x.name) };
  }
  vat(rate: number | null) { return rate === null ? {} : { VatGroup: code(this.cfg.vat[String(rate)], 'VAT rate', `${rate}%`) }; }
  walkin(shop: Row) { return code(shop.sap_customer || this.cfg.walkin, 'walk-in customer', shop.name); }
  /** Only customers who owe money get their own card in SAP. */
  async customer(id: string): Promise<string> {
    const cu = this.db.get('SELECT * FROM customers WHERE id=?', id)!;
    if (cu.sap_code) return cu.sap_code;
    const card = `MG${id.replaceAll('-', '').slice(0, 13).toUpperCase()}`;
    if (!(await this.sap.one(`BusinessPartners('${card}')?$select=CardCode`))) await this.sap.post('BusinessPartners', { CardCode: card, CardName: String(cu.name).slice(0, 100), CardType: 'cCustomer', ...(cu.phone ? { Phone1: String(cu.phone).slice(0, 20) } : {}) });
    this.db.update('customers', id, { sap_code: card });
    return card;
  }
  pay(card: string, type: 'rCustomer' | 'rSupplier', date: string, amount: number, to: { cash: boolean; account: string }, doc?: { entry: number; kind: string; apply: number }): Row {
    return {
      DocType: type, CardCode: card, DocDate: date, ...(to.cash ? { CashSum: amount, CashAccount: to.account } : { TransferSum: amount, TransferAccount: to.account, TransferDate: date }),
      ...(doc && doc.apply > 0 ? { PaymentInvoices: [{ DocEntry: doc.entry, SumApplied: doc.apply, InvoiceType: doc.kind }] } : {}),
    };
  }
  /** Money moves from one account to another. */
  journal(date: string, amount: number, debit: string, credit: string): Row {
    return { ReferenceDate: date, DueDate: date, TaxDate: date, JournalEntryLines: [{ AccountCode: debit, Debit: amount, Credit: 0 }, { AccountCode: credit, Debit: 0, Credit: amount }] };
  }

  async sale(id: string) {
    const db = this.db, o = db.get('SELECT * FROM orders WHERE id=?', id)!, shop = this.shop(o.shop_id), date = localDay(Date.parse(o.at));
    const items = db.all('SELECT * FROM order_items WHERE order_id=? ORDER BY rowid', id), sum = (l: Row[]) => l.reduce((s, x) => s + x.total, 0);
    const sold = items.filter((i) => i.kind === 'sale'), back = items.filter((i) => i.kind === 'return'), soldSum = sum(sold), backSum = sum(back);
    const pays = db.all("SELECT cashbox_id, payment_type_id, user_id, SUM(amount) amount FROM cash_ops WHERE ref_id=? AND kind IN('sale','return') GROUP BY payment_type_id ORDER BY rowid", id);
    const gift = db.get('SELECT COALESCE(SUM(amount),0) a FROM gift_uses WHERE order_id=?', id)!.a;
    const owes = (order: string | null) => !!order && !!db.get('SELECT 1 FROM debts WHERE order_id=?', order);
    // In an exchange the returned goods pay for part of the new ones. In SAP that part goes through the clearing account.
    const swap = Math.min(o.refunded, soldSum);
    type Settle = { key: string; amount: number; to: { cash: boolean; account: string } };
    const transfer = (key: string, amount: number, k: 'cashback' | 'gift' | 'clearing'): Settle[] => (amount > 0 ? [{ key, amount, to: { cash: false, account: this.account(k) } }] : []);
    const money = (sign: 1 | -1): Settle[] => pays.filter((p) => p.amount * sign > 0).map((p, i) => ({ key: `P${i + 1}`, amount: p.amount * sign, to: this.money(p.cashbox_id, p.payment_type_id, p.user_id) }));
    const paid = [...transfer('PS', swap, 'clearing'), ...transfer('PC', o.cashback_used, 'cashback'), ...transfer('PG', gift, 'gift'), ...money(1)];
    const refunds = [...transfer('RS', swap, 'clearing'), ...transfer('RC', o.cashback_back, 'cashback'), ...money(-1).map((x) => ({ ...x, key: `R${x.key}` }))];
    const lines = (l: Row[]) => l.map((i) => ({ ItemCode: this.item(i.product_id), Quantity: i.qty, WarehouseCode: shop.whs, PriceAfterVAT: Math.round((i.total / i.qty) * 1e6) / 1e6, ...this.vat(i.vat_rate) }));
    const soldLines = await this.withNumbers(lines(sold), sold, (i) => i.lots, this.steps.INV?.entry ? 'back' : 'out'), backLines = await this.withNumbers(lines(back), back, (i) => i.lots, 'back');
    // Everything above fails before SAP has got anything, so a missing code never leaves half a sale there.
    const card = o.customer_id && (owes(id) || owes(o.parent_id)) ? await this.customer(o.customer_id) : this.walkin(shop);
    const due = db.get('SELECT due_date FROM debts WHERE order_id=?', id)?.due_date;
    const head = { CardCode: card, DocDate: date, TaxDate: date, DocDueDate: due && due > date ? due : date, Comments: `EMG pos #${o.number}` };
    for (const [step, entity, rows, total, list, kind, payEntity] of [
      ['INV', 'Invoices', soldLines, soldSum, paid, 'it_Invoice', 'IncomingPayments'], ['CRN', 'CreditNotes', backLines, backSum, refunds, 'it_CredItnote', 'VendorPayments'],
    ] as [string, string, Row[], number, Settle[], string, string][]) {
      if (!rows.length) continue;
      const doc = await this.make(step, DOC(entity), { ...head, DocumentLines: rows });
      const inSap = doc.total ?? total;
      // Rounding of a single price can differ by a so‘m a line. Anything more means different VAT or price rules.
      if (Math.abs(inSap - total) > Math.max(1, rows.length)) throw new AppError(`SAP counted ${inSap} instead of ${total}`);
      let open = inSap;
      for (const p of list) { const apply = Math.min(p.amount, open); await this.make(p.key, PAY(payEntity), this.pay(card, 'rCustomer', date, p.amount, p.to, { entry: doc.entry!, kind, apply })); open -= apply; }
    }
  }

  async repay(id: string) {
    const x = this.db.get('SELECT * FROM cash_ops WHERE id=?', id)!, debt = this.db.get('SELECT * FROM debts WHERE id=?', x.ref_id)!;
    const before = this.db.get("SELECT * FROM sap_queue WHERE kind='sale' AND ref_id=?", debt.order_id);
    if (before && !['done', 'skipped'].includes(before.status)) throw new Later('The sale itself is not in SAP yet');
    const entry = before && (JSON.parse(before.steps).INV as Step | undefined)?.entry, to = this.money(x.cashbox_id, x.payment_type_id, x.user_id);
    await this.make('P1', PAY('IncomingPayments'), this.pay(await this.customer(debt.customer_id), 'rCustomer', localDay(Date.parse(x.at)), x.amount, to, entry ? { entry, kind: 'it_Invoice', apply: x.amount } : undefined));
  }

  async cash(id: string) {
    const x = this.db.get('SELECT * FROM cash_ops WHERE id=?', id)!, date = localDay(Date.parse(x.at)), here = this.money(x.cashbox_id, x.payment_type_id, x.user_id), amount = Math.abs(x.amount);
    if (x.kind === 'supplier_pay') {
      const s = this.db.get('SELECT * FROM suppliers WHERE id=?', x.supplier_id)!;
      await this.make('P1', PAY('VendorPayments'), this.pay(code(s.sap_code, 'supplier', s.name), 'rSupplier', date, amount, here)); return;
    }
    let other = '';
    if (x.kind === 'income' || x.kind === 'expense') { const f = this.db.get('SELECT * FROM fin_categories WHERE id=?', x.category_id)!; other = code(f.sap_account, 'category', f.name); }
    else if (x.kind === 'transfer_out') { const y = this.db.get("SELECT * FROM cash_ops WHERE kind='transfer_in' AND ref_id=?", x.ref_id)!; other = this.money(y.cashbox_id, y.payment_type_id, y.user_id).account; }
    else other = this.account(x.kind === 'collection' ? 'collection' : 'gift');
    // Moving cash between tills that share an account changes nothing in SAP.
    if (other === here.account) return;
    await this.make('J1', JOURNAL, x.amount > 0 ? this.journal(date, amount, here.account, other) : this.journal(date, amount, other, here.account));
  }

  async shift(id: string) {
    const s = this.db.get('SELECT * FROM shifts WHERE id=?', id)!, diff = s.counted - s.expected, cash = this.money(s.cashbox_id, this.db.get('SELECT id FROM payment_types WHERE is_cash=1 ORDER BY sort LIMIT 1')!.id, s.closed_by).account;
    const date = localDay(Date.parse(s.closed_at)), other = this.account('shift');
    if (diff) await this.make('J1', JOURNAL, diff > 0 ? this.journal(date, diff, cash, other) : this.journal(date, -diff, other, cash));
  }

  async stock(id: string) {
    const d = this.db.get('SELECT * FROM documents WHERE id=?', id)!, date = localDay(Date.parse(d.finished_at)), shop = this.shop(d.shop_id), items = this.db.all('SELECT * FROM document_items WHERE doc_id=? ORDER BY rowid', id);
    const got = (i: Row) => (d.type === 'order' || d.type === 'transfer' ? i.fact_qty ?? i.qty : i.qty) as number, codes = (i: Row) => i.fact_lots ?? i.lots, some = items.filter((i) => got(i) > 0);
    if (d.type === 'transfer') {
      const to = this.shop(d.to_shop_id), lines = await this.withNumbers(some.map((i) => ({ ItemCode: this.item(i.product_id), Quantity: got(i), WarehouseCode: to.whs, FromWarehouseCode: shop.whs })), some, codes, 'out');
      if (lines.length) await this.make('TR', STOCK('StockTransfers'), { DocDate: date, FromWarehouse: shop.whs, ToWarehouse: to.whs, StockTransferLines: lines });
      return;
    }
    if (d.supplier_id && ['import', 'order', 'order_return'].includes(d.type)) {
      const s = this.db.get('SELECT * FROM suppliers WHERE id=?', d.supplier_id)!, card = code(s.sap_code, 'supplier', s.name), back = d.type === 'order_return';
      const lines = await this.withNumbers(some.map((i) => ({ ItemCode: this.item(i.product_id), Quantity: got(i), WarehouseCode: shop.whs, PriceAfterVAT: i.supply })), some, codes, back ? 'out' : 'new');
      if (lines.length) await this.make(back ? 'PR' : 'GR', DOC(back ? 'PurchaseReturns' : 'PurchaseDeliveryNotes'), { CardCode: card, DocDate: date, DocDueDate: date, TaxDate: date, Comments: `EMG pos #${d.number}`, DocumentLines: lines });
      return;
    }
    const change = (i: Row) => (d.type === 'stocktaking' ? Math.round((i.fact_qty - i.qty) * 1000) / 1000 : d.type === 'writeoff' ? -i.qty : got(i));
    const list = items.map((i) => ({ i, n: change(i) })).filter((x) => x.n), account = list.length ? this.account('stock') : '';
    // A count sends the numbers that were found, or that are gone.
    const changed = (i: Row, n: number) => { const was = readLots(i.lots); if (d.type !== 'stocktaking') return was; if (i.fact_lots === null) return []; const found = readLots(i.fact_lots); return n > 0 ? minusLots(found, was) : minusLots(was, found); };
    const line = ({ i, n }: { i: Row; n: number }) => ({ ItemCode: this.item(i.product_id), Quantity: Math.abs(n), WarehouseCode: shop.whs, AccountCode: account, ...(n > 0 ? { UnitPrice: i.supply } : {}) });
    const part = async (l: typeof list, way: 'new' | 'out') => this.withNumbers(l.map(line), l.map((x) => ({ ...x.i, n: x.n })), (i) => changed(i, i.n), way);
    const more = await part(list.filter((x) => x.n > 0), 'new'), less = await part(list.filter((x) => x.n < 0), this.steps.GO?.entry ? 'new' : 'out');
    if (more.length) await this.make('GI', STOCK('InventoryGenEntries'), { DocDate: date, DocumentLines: more });
    if (less.length) await this.make('GO', STOCK('InventoryGenExits'), { DocDate: date, DocumentLines: less });
  }

  run() { const id = this.row.ref_id; switch (this.row.kind) { case 'sale': return this.sale(id); case 'repay': return this.repay(id); case 'cash': return this.cash(id); case 'shift': return this.shift(id); case 'stock': return this.stock(id); default: throw new AppError('Unknown operation'); } }
}

/* ───────── The worker ───────── */

const WAIT = [15, 60, 300, 900, 3600]; // seconds
export class Sap {
  db: Db; client: SapClient | null; practice: boolean;
  private busy: Promise<void> | null = null;
  constructor(db: Db, client: SapClient | null, practice = false) { this.db = db; this.client = client; this.practice = practice; }
  get on() { return this.db.setting('sap_on') === '1'; }

  /** Sends everything that is due. Only one run at a time, so nothing is sent twice. */
  drain(): Promise<void> { return (this.busy ??= this.work().finally(() => { this.busy = null; })); }
  private async work() {
    if (!this.on || !this.client) return;
    let last = 0;
    for (;;) {
      const row = this.db.get("SELECT * FROM sap_queue WHERE status='waiting' AND id>? AND (next_at IS NULL OR next_at<=?) ORDER BY id LIMIT 1", last, now());
      if (!row) return;
      last = row.id;
      const later = (error: string) => this.db.update('sap_queue', row.id, { error, tries: row.tries + 1, next_at: new Date(Date.now() + WAIT[Math.min(row.tries, WAIT.length - 1)]! * 1000).toISOString() });
      try {
        const job = new Job(this.db, this.client, row);
        await job.run();
        this.db.update('sap_queue', row.id, { status: 'done', error: null, next_at: null, sent_at: now(), sap_num: Object.values(job.steps)[0]?.num?.toString() ?? null });
        this.db.setSetting('sap_last', now());
      } catch (e) {
        const m = (e as Error).message;
        if (e instanceof Later) later(m);
        else if (e instanceof SapAway) { later(m); return; } // SAP is away for the others too
        else { if (!(e instanceof AppError || e instanceof SapRefused)) console.error(e); this.db.update('sap_queue', row.id, { status: 'failed', error: m, tries: row.tries + 1, next_at: null }); }
      }
    }
  }
  need(): SapClient { if (!this.client) throw new AppError('SAP is not connected on the server', 409); return this.client; }
  /** Runs a request a person is waiting for, and explains a failure instead of "something went wrong". */
  private async ask<T>(fn: (s: SapClient) => Promise<T>): Promise<T> {
    const s = this.need();
    try { return await fn(s); } catch (e) { if (e instanceof SapAway || e instanceof SapRefused) throw new AppError(`SAP: ${e.message}`, 409); throw e; }
  }
  check() { return this.ask(async (s) => ({ missing: missingFields(await s.metadata()) })); }

  /** SAP is the owner of names and prices. Products are matched by SAP code, then by barcode. */
  pull(u: User) {
    return this.ask(async (s) => {
      const cfg = sapConfig(this.db), items = await s.list('Items', { select: 'ItemCode,ItemName,BarCode,Valid,ItemPrices', filter: "SalesItem eq 'tYES'" }), r = { created: 0, linked: 0, prices: 0, archived: 0, skipped: 0 };
      this.db.tx(() => {
        for (const x of items) {
          const sap_code = String(x.ItemCode), barcode = String(x.BarCode ?? '').trim(), name = String(x.ItemName ?? '').trim() || sap_code;
          const price = Math.round(Number(x.ItemPrices?.find((p: Row) => p.PriceList === cfg.pricelist)?.Price) || 0);
          let p = this.db.get('SELECT * FROM products WHERE sap_code=?', sap_code);
          if (!p && barcode) { p = this.db.get("SELECT * FROM products WHERE barcode=? AND COALESCE(sap_code,'')=''", barcode); if (p) r.linked++; }
          if (!p) {
            // Without a price it could be sold for nothing; a switched-off item is not wanted either.
            if (x.Valid === 'tNO' || price <= 0 || (barcode && this.db.get('SELECT 1 FROM products WHERE barcode=?', barcode))) { r.skipped++; continue; }
            this.db.update('products', saveProduct(this.db, u, { name, barcode, sku: sap_code, retail: price }), { sap_code }); r.created++; continue;
          }
          if (x.Valid === 'tNO' && !p.archived) r.archived++;
          this.db.update('products', p.id, { sap_code, name, ...(x.Valid === 'tNO' ? { archived: 1 } : {}) });
          if (price > 0 && this.db.get('SELECT 1 FROM shops s LEFT JOIN prices p ON p.shop_id=s.id AND p.product_id=? WHERE COALESCE(p.retail,-1)<>?', p.id, price)) {
            this.db.run('INSERT INTO prices(product_id,shop_id,supply,retail) SELECT ?,id,0,? FROM shops WHERE true ON CONFLICT(product_id,shop_id) DO UPDATE SET retail=excluded.retail', p.id, price); r.prices++;
          }
        }
        this.db.audit(u.id, 'sap.pull', `${items.length}`);
      });
      return { ...r, total: items.length };
    });
  }
  /**
   * SAP says which products have serial or batch numbers and which numbers lie in each warehouse. The stock of those products becomes the same as in SAP.
   * A product with work that SAP does not know about yet is left alone, or something already sold would come back.
   */
  pullNumbers(u: User) {
    return this.ask(async (s) => {
      const db = this.db, last = db.get('SELECT COALESCE(MAX(id),0) n FROM movements')!.n;
      const items = new Map((await s.list('Items', { select: 'ItemCode,ManageSerialNumbers,ManageBatchNumbers', filter: "InventoryItem eq 'tYES'" })).map((x) => [String(x.ItemCode), x.ManageSerialNumbers === 'tYES' ? 1 : x.ManageBatchNumbers === 'tYES' ? 2 : 0]));
      const there = new Map<string, Lot[]>();
      for (const q of [QUERIES.serials, QUERIES.batches]) for (const x of await s.query(q)) {
        const code = String(x.DistNumber ?? '').trim(), qty = Number(x.Quantity), key = `${x.ItemCode}\n${x.WhsCode}`, list = there.get(key) ?? [], same = list.find((l) => l.code === code);
        if (!code || !(qty > 0)) throw new AppError('SAP sent a number without its code or quantity');
        if (same) same.qty = Math.round((same.qty + qty) * 1000) / 1000; else list.push({ code, qty });
        there.set(key, list);
      }
      const r = { products: 0, numbers: 0, changed: 0, left: [] as string[] };
      db.tx(() => {
        const unsent = new Set(db.all(`SELECT i.product_id id FROM sap_queue q JOIN order_items i ON i.order_id=q.ref_id WHERE q.kind='sale' AND q.status IN('waiting','failed')
          UNION SELECT i.product_id FROM sap_queue q JOIN document_items i ON i.doc_id=q.ref_id WHERE q.kind='stock' AND q.status IN('waiting','failed')
          UNION SELECT i.product_id FROM documents d JOIN document_items i ON i.doc_id=d.id WHERE d.type='transfer' AND d.status='sent' UNION SELECT product_id FROM movements WHERE id>?`, last).map((x) => x.id));
        // Sales by bank transfer are entered in SAP by hand, nobody knows when.
        const byHand = new Map<string, Map<string, number>>();
        for (const x of db.all(`SELECT i.product_id, i.kind, i.lots FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.lots<>'[]' AND ${BY_HAND}`)) {
          const m = byHand.get(x.product_id) ?? new Map<string, number>(); byHand.set(x.product_id, m);
          for (const l of readLots(x.lots)) m.set(l.code, (m.get(l.code) ?? 0) + (x.kind === 'sale' ? l.qty : -l.qty));
        }
        // Two shops on one warehouse cannot be told apart in SAP.
        const shops = db.all("SELECT id, sap_code FROM shops s WHERE COALESCE(sap_code,'')<>'' AND (SELECT COUNT(*) FROM shops x WHERE x.sap_code=s.sap_code)=1");
        for (const p of db.all("SELECT * FROM products WHERE COALESCE(sap_code,'')<>'' AND type='product' AND is_variative=0 ORDER BY name")) {
          const series = items.get(p.sap_code);
          if (series === undefined || (!series && !p.series)) continue;
          const out = [...(byHand.get(p.id) ?? [])].filter(([, n]) => n > 0).map(([code]) => code);
          if (unsent.has(p.id) || (series === 2 && out.length) || (series && db.get('SELECT 1 FROM bundle_items WHERE product_id=?', p.id))) { r.left.push(p.name); continue; }
          let changed = false;
          if (p.series !== series) { db.run('DELETE FROM lots WHERE product_id=?', p.id); db.update('products', p.id, { series }); changed = true; }
          if (series) for (const shop of shops) {
            const lots = (there.get(`${p.sap_code}\n${shop.sap_code}`) ?? []).filter((l) => !out.includes(l.code));
            r.numbers += lots.length;
            if (takeLots(db, u, { ...p, series }, shop.id, lots)) changed = true;
          }
          r.products++; if (changed) r.changed++;
        }
        db.audit(u.id, 'sap.numbers', `${r.numbers}`);
      });
      return r;
    });
  }
  /** Stock in EMG pos against stock in SAP. Records still in the queue explain part of a difference. */
  compare() {
    return this.ask(async (s) => {
      const items = await s.list('Items', { select: 'ItemCode,ItemWarehouseInfoCollection', filter: "InventoryItem eq 'tYES'" }), there = new Map<string, number>();
      for (const x of items) for (const w of x.ItemWarehouseInfoCollection ?? []) there.set(`${x.ItemCode}\n${w.WarehouseCode}`, Number(w.InStock) || 0);
      const known = new Set(items.map((x) => String(x.ItemCode)));
      const rows = this.db.all(`SELECT p.id||s.id id, p.name, p.sap_code item, s.name shop, s.sap_code whs, COALESCE(k.qty,0) mg FROM products p CROSS JOIN shops s LEFT JOIN stock k ON k.product_id=p.id AND k.shop_id=s.id
        WHERE COALESCE(p.sap_code,'')<>'' AND COALESCE(s.sap_code,'')<>'' AND p.type='product' AND p.is_variative=0 ORDER BY p.name`)
        .map((r) => ({ ...r, sap: known.has(r.item) ? there.get(`${r.item}\n${r.whs}`) ?? 0 : null }) as Row).filter((r) => r.sap === null || Math.abs(r.sap - r.mg) > 0.0005);
      return { rows, unsent: this.db.get("SELECT COUNT(*) n FROM sap_queue WHERE status IN('waiting','failed')")!.n };
    });
  }
}
