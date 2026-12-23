// A pretend SAP Business One for the demo and the tests. It keeps nothing after a restart and is never used with a real shop.
import type { Db, Row } from './db.ts';

export type Practice = { http: typeof fetch; docs: Record<string, Row[]>; items: Row[]; numbers: Row[]; queries: Map<string, string>; accounts: Set<string> | null; down: boolean; loseAnswer: boolean; expire: () => void; vatError: number };
const TARGETS: Record<string, [entry: string, num: string]> = {
  Invoices: ['DocEntry', 'DocNum'], CreditNotes: ['DocEntry', 'DocNum'], IncomingPayments: ['DocEntry', 'DocNum'], VendorPayments: ['DocEntry', 'DocNum'], JournalEntries: ['JdtNum', 'Number'], StockTransfers: ['DocEntry', 'DocNum'],
  InventoryGenEntries: ['DocEntry', 'DocNum'], InventoryGenExits: ['DocEntry', 'DocNum'], PurchaseDeliveryNotes: ['DocEntry', 'DocNum'], PurchaseReturns: ['DocEntry', 'DocNum'], BusinessPartners: ['CardCode', 'CardCode'],
};
const TYPES: Record<string, string> = {
  Document: 'CardCode DocDate DocDueDate TaxDate NumAtCard Comments DocumentLines DocEntry DocNum DocTotal', DocumentLine: 'ItemCode Quantity WarehouseCode PriceAfterVAT UnitPrice VatGroup AccountCode BatchNumbers SerialNumbers',
  Payment: 'DocType CardCode DocDate Remarks CashSum CashAccount TransferSum TransferAccount TransferDate PaymentInvoices DocEntry DocNum', PaymentInvoice: 'DocEntry SumApplied InvoiceType',
  JournalEntry: 'Memo ReferenceDate DueDate TaxDate JournalEntryLines JdtNum', JournalEntryLine: 'AccountCode Debit Credit', StockTransfer: 'DocDate FromWarehouse ToWarehouse Comments StockTransferLines DocEntry DocNum',
  StockTransferLine: 'ItemCode Quantity WarehouseCode FromWarehouseCode BatchNumbers SerialNumbers', BusinessPartner: 'CardCode CardName CardType Phone1', Item: 'ItemCode ItemName BarCode Valid SalesItem ItemPrices ItemWarehouseInfoCollection ManageSerialNumbers ManageBatchNumbers',
};
export const practiceMetadata = Object.entries(TYPES).map(([n, f]) => `<EntityType Name="${n}">${f.split(' ').map((x) => `<Property Name="${x}" Type="Edm.String"/>`).join('')}</EntityType>`).join('');

export function practiceSap(items: Row[] = [], accounts: string[] | null = null, numbers: Row[] = []): Practice {
  const docs: Record<string, Row[]> = Object.fromEntries(Object.keys(TARGETS).map((k) => [k, []]));
  let session = '', n = Math.floor(Date.now() / 1000) % 1_000_000_00;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const no = (message: string, code = -5002, status = 400) => json({ error: { code: String(code), message } }, status);
  const p: Practice = {
    docs, items, numbers, queries: new Map(), accounts: accounts && new Set(accounts), down: false, loseAnswer: false, vatError: 0, expire: () => { session = ''; },
    http: (async (input: any, init: any = {}) => {
      if (p.down) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      const url = new URL(String(input)), path = decodeURIComponent(url.pathname).replace(/^\/b1s\/v2\//, ''), body = init.body ? JSON.parse(init.body) : null;
      if (path === 'Login') {
        if (body.Password === 'wrong') return no('Invalid login credential', -304, 401);
        session = `s${++n}`; return json({ SessionId: session }, 200, { 'set-cookie': `B1SESSION=${session}; HttpOnly` });
      }
      if (!session || !String(init.headers?.cookie).includes(`B1SESSION=${session}`)) return no('Invalid session or session already timeout.', 301, 401);
      if (path === '$metadata') return new Response(practiceMetadata);
      const one = /^BusinessPartners\('(.+)'\)$/.exec(path);
      if (one) { const b = docs.BusinessPartners!.find((x) => x.CardCode === one[1]); return b ? json(b) : no('No matching records found', -2028, 404); }
      const query = /^SQLQueries\('(.+)'\)\/List$/.exec(path);
      if (query) {
        const text = p.queries.get(query[1]!), arg = (k: string) => url.searchParams.get(k)?.replace(/^'|'$/g, '').replaceAll("''", "'");
        if (text === undefined) return no('No matching records found', -2028, 404);
        const serial = /OSR/.test(text), all = p.numbers.filter((x) => x.serial === serial && (arg('item') === undefined ? x.Quantity > 0 : x.ItemCode === arg('item') && x.DistNumber === arg('code')));
        const from = Number(url.searchParams.get('$skip') ?? 0);
        return json({ value: all.slice(from, from + 5), ...(from + 5 < all.length ? { 'odata.nextLink': `SQLQueries('${query[1]}')/List?&$skip=${from + 5}` } : {}) });
      }
      if (path === 'SQLQueries' && init.method === 'POST') { p.queries.set(body.SqlCode, body.SqlText); return json(body, 201); }
      if (init.method === 'GET') {
        const skip = Number(url.searchParams.get('$skip') ?? 0), f = /^(\w+) eq '(.*)'$/.exec(url.searchParams.get('$filter') ?? '');
        const all = path === 'Items' ? p.items : (docs[path] ?? []).filter((x) => !f || x[f[1]!] === f[2]!.replaceAll("''", "'"));
        if (skip + 100 < all.length) url.searchParams.set('$skip', String(skip + 100));
        return json({ value: all.slice(skip, skip + 100), ...(skip + 100 < all.length ? { '@odata.nextLink': `${path}${url.search}` } : {}) });
      }
      const t = TARGETS[path]; if (!t) return no('Unrecognized resource path.', -1000, 404);
      // The checks a real SAP would make first.
      const used = [body.CashAccount, body.TransferAccount, ...(body.JournalEntryLines ?? []).map((l: Row) => l.AccountCode)].filter(Boolean);
      for (const a of used) if (p.accounts && !p.accounts.has(a)) return no(`G/L account '${a}' is not valid`, -10);
      if (body.JournalEntryLines && body.JournalEntryLines.reduce((s: number, l: Row) => s + l.Debit - l.Credit, 0) !== 0) return no('Unbalanced transaction', -5002);
      for (const l of body.PaymentInvoices ?? []) {
        const doc = docs[l.InvoiceType === 'it_Invoice' ? 'Invoices' : 'CreditNotes']!.find((x) => x.DocEntry === l.DocEntry);
        if (doc && doc.CardCode !== body.CardCode) return no('The document belongs to another business partner', -5002);
        if (doc && doc.open < l.SumApplied) return no('Payment amount is greater than the invoice amount', -5002);
        if (doc) doc.open -= l.SumApplied;
      }
      const saved: Row = { ...body, [t[1]]: path === 'BusinessPartners' ? body.CardCode : ++n, [t[0]]: path === 'BusinessPartners' ? body.CardCode : n };
      if (path === 'Invoices' || path === 'CreditNotes') { saved.DocTotal = Math.round(body.DocumentLines.reduce((s: number, l: Row) => s + l.Quantity * l.PriceAfterVAT, 0)) + p.vatError; saved.open = saved.DocTotal; }
      const sign = ({ Invoices: -1, CreditNotes: 1, InventoryGenEntries: 1, InventoryGenExits: -1, PurchaseDeliveryNotes: 1, PurchaseReturns: -1, StockTransfers: 1 } as Record<string, number>)[path] ?? 0;
      const shift = (item: string, whs: string, qty: number) => { const w = p.items.find((x) => x.ItemCode === item)?.ItemWarehouseInfoCollection?.find((x: Row) => x.WarehouseCode === whs); if (w) w.InStock += qty; };
      for (const l of body.DocumentLines ?? body.StockTransferLines ?? []) for (const x of [...(l.SerialNumbers ?? []), ...(l.BatchNumbers ?? [])]) {
        const serial = !!l.SerialNumbers, name = x.InternalSerialNumber ?? x.BatchNumber, leaves = sign < 0 ? l.WarehouseCode : l.FromWarehouseCode, at = (whs: string) => p.numbers.find((y) => y.serial === serial && y.ItemCode === l.ItemCode && y.WhsCode === whs && y.DistNumber === name);
        if (leaves) { const y = at(leaves); if (!y || y.Quantity < x.Quantity || (serial && y.SysNumber !== x.SystemSerialNumber)) return no(`Cannot use number ${name} of item ${l.ItemCode}`, -5002); y.Quantity -= x.Quantity; }
        if (sign > 0) { const y = at(l.WarehouseCode); if (y) y.Quantity += x.Quantity; else p.numbers.push({ serial, ItemCode: l.ItemCode, WhsCode: l.WarehouseCode, DistNumber: name, SysNumber: p.numbers.find((z) => z.serial === serial && z.ItemCode === l.ItemCode && z.DistNumber === name)?.SysNumber ?? p.numbers.length + 1, Quantity: x.Quantity }); }
      }
      for (const l of body.DocumentLines ?? body.StockTransferLines ?? []) { shift(l.ItemCode, l.WarehouseCode, sign * l.Quantity); if (l.FromWarehouseCode) shift(l.ItemCode, l.FromWarehouseCode, -l.Quantity); }
      docs[path]!.push(saved);
      if (p.loseAnswer) { p.loseAnswer = false; throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } }); }
      return json(saved, 201);
    }) as typeof fetch,
  };
  return p;
}

/** The demo catalogue as SAP would show it, with one price changed and one new product. */
export function practiceItems(db: Db): Row[] {
  const list = db.all("SELECT p.*, (SELECT MAX(retail) FROM prices WHERE product_id=p.id) retail FROM products p WHERE is_variative=0 ORDER BY name");
  const whs = db.all('SELECT * FROM shops'), stock = (p: string) => whs.map((s) => ({ WarehouseCode: s.sap_code, InStock: db.get('SELECT qty FROM stock WHERE product_id=? AND shop_id=?', p, s.id)?.qty ?? 0 }));
  return [...list.map((p, i) => ({ ItemCode: p.sap_code || `D${String(i + 1).padStart(4, '0')}`, ItemName: p.name, BarCode: p.barcode, Valid: 'tYES', ItemPrices: [{ PriceList: 1, Price: p.retail }], ItemWarehouseInfoCollection: stock(p.id), ManageSerialNumbers: i === 0 ? 'tYES' : 'tNO', ManageBatchNumbers: i === 1 ? 'tYES' : 'tNO' })),
    { ItemCode: 'D9001', ItemName: 'Wool scarf', BarCode: '4780000000019', Valid: 'tYES', ItemPrices: [{ PriceList: 1, Price: 159000 }], ItemWarehouseInfoCollection: whs.map((s) => ({ WarehouseCode: s.sap_code, InStock: 0 })) }];
}
/** Invented numbers for the demo items that have them, as many as there are in stock. */
export const practiceNumbers = (items: Row[]): Row[] => items.flatMap((x) => (x.ItemWarehouseInfoCollection as Row[]).flatMap((w) => {
  const row = (serial: boolean, DistNumber: string, Quantity: number, SysNumber: number) => ({ serial, ItemCode: x.ItemCode, WhsCode: w.WarehouseCode, DistNumber, SysNumber, Quantity });
  if (x.ManageSerialNumbers === 'tYES') return Array.from({ length: w.InStock }, (_, i) => row(true, `SN-${w.WarehouseCode}-${String(i + 1).padStart(3, '0')}`, 1, Number(w.WarehouseCode) * 1000 + i));
  return x.ManageBatchNumbers === 'tYES' && w.InStock > 0 ? [row(false, `LOT-${w.WarehouseCode}`, w.InStock, Number(w.WarehouseCode))] : [];
}));
