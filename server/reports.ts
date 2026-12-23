// Read-only reports. Each returns columns + rows; the interface renders and exports them all the same way.
import { AppError, type Db, type Row } from './db.ts';
import { debtLeft } from './core.ts';

export type Column = { key: string; label: string; type?: 'money' | 'qty' | 'pct' | 'date'; cost?: boolean; sum?: boolean };
export type Report = { columns: Column[]; rows: Row[]; totals?: Row };
export type Range = { from: string; to: string; shops: string[]; group: 'day' | 'month' | 'hour' };

/** Uzbekistan is UTC+5 all year; days in reports are local days. */
const TZ = "'+5 hours'";
export const dayStart = (d: string) => new Date(`${d}T00:00:00+05:00`).toISOString();
export const dayEnd = (d: string) => new Date(Date.parse(`${d}T00:00:00+05:00`) + 86_400_000).toISOString();
export const localDay = (t = Date.now()) => new Date(t + 5 * 3_600_000).toISOString().slice(0, 10);

const m = (key: string, label: string, o: Partial<Column> = {}): Column => ({ key, label, type: 'money', sum: true, ...o });
const q = (key: string, label: string, o: Partial<Column> = {}): Column => ({ key, label, type: 'qty', sum: true, ...o });
const t = (key: string, label: string, o: Partial<Column> = {}): Column => ({ key, label, ...o });
const marks = (a: unknown[]) => a.map(() => '?').join(',');
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);

function done(columns: Column[], rows: Row[], fix?: (total: Row) => void): Report {
  const totals: Row = {};
  for (const c of columns) if (c.sum) totals[c.key] = Math.round(rows.reduce((s, r) => s + (r[c.key] || 0), 0) * 1000) / 1000;
  fix?.(totals);
  return { columns, rows, totals };
}

// One row per receipt line, signed: returns are negative.
const LINES = `SELECT o.id order_id, o.at, o.shop_id, o.type, o.customer_id, o.cashier_id, o.void_at, i.seller_id, i.product_id, i.promo_id, i.promo_sum, i.kind,
  CASE i.kind WHEN 'sale' THEN i.qty ELSE 0 END sold, CASE i.kind WHEN 'return' THEN i.qty ELSE 0 END returned,
  CASE i.kind WHEN 'sale' THEN ROUND(i.price*i.qty) ELSE 0 END gross, CASE i.kind WHEN 'sale' THEN i.discount ELSE 0 END discount,
  CASE i.kind WHEN 'return' THEN i.total ELSE 0 END returned_sum,
  CASE i.kind WHEN 'sale' THEN i.total ELSE -i.total END net, CASE i.kind WHEN 'sale' THEN i.supply_sum ELSE -i.supply_sum END cost
  FROM order_items i JOIN orders o ON o.id=i.order_id`;
const SUMS = `SUM(gross) gross, SUM(discount) discount, SUM(returned_sum) returned_sum, SUM(net) net, SUM(cost) cost, SUM(net)-SUM(cost) profit, SUM(sold) sold, SUM(returned) returned,
  COUNT(DISTINCT CASE WHEN kind='sale' AND void_at IS NULL THEN order_id END) receipts, SUM(CASE WHEN kind='sale' AND void_at IS NULL THEN net ELSE 0 END) sale_net`;
const SALE_COLS: Column[] = [
  m('gross', 'Sales before discount'), m('discount', 'Discounts'), m('returned_sum', 'Returns'), m('net', 'Net revenue'),
  m('cost', 'Cost of goods', { cost: true }), m('profit', 'Gross profit', { cost: true }), { key: 'margin', label: 'Margin, %', type: 'pct', cost: true },
  q('sold', 'Units sold'), q('returned', 'Units returned'), q('receipts', 'Receipts'), m('average', 'Average receipt', { sum: false }),
];
const derive = (r: Row) => { r.margin = pct(r.profit, r.net); r.average = r.receipts ? Math.round((r.sale_net ?? 0) / r.receipts) : 0; return r; };
const PRODUCT_COLS = [t('name', 'Product'), t('sku', 'SKU'), t('barcode', 'Barcode'), t('category', 'Category'), t('brand', 'Brand')];
const PRODUCT_JOIN = 'JOIN products p ON p.id=x.product_id LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN brands b ON b.id=p.brand_id';
const PRODUCT_SEL = 'p.name, p.sku, p.barcode, c.name category, b.name brand';

function saleGroup(db: Db, r: Range, key: string, select: string, join: string, cols: Column[], order = 'net DESC') {
  const rows = db.all(`SELECT ${select}, ${SUMS} FROM (${LINES} WHERE o.at>=? AND o.at<? AND o.shop_id IN(${marks(r.shops)})) x ${join} GROUP BY ${key} ORDER BY ${order}`,
    dayStart(r.from), dayEnd(r.to), ...r.shops).map(derive);
  return done([...cols, ...SALE_COLS], rows, (total) => { total.sale_net = rows.reduce((s, x) => s + x.sale_net, 0); derive(total); });
}

const documents = (db: Db, r: Range, type: string) => {
  const rows = db.all(`SELECT d.finished_at at, d.number, s.name shop, ts.name to_shop, sp.name supplier, d.reason, u.name user, p.name, p.barcode, i.qty, i.fact_qty, i.supply, i.retail
    FROM documents d JOIN document_items i ON i.doc_id=d.id JOIN products p ON p.id=i.product_id JOIN shops s ON s.id=d.shop_id LEFT JOIN shops ts ON ts.id=d.to_shop_id LEFT JOIN suppliers sp ON sp.id=d.supplier_id JOIN users u ON u.id=d.user_id
    WHERE d.status='finished' AND d.type IN(${type}) AND d.finished_at>=? AND d.finished_at<? AND d.shop_id IN(${marks(r.shops)}) ORDER BY d.finished_at DESC`, dayStart(r.from), dayEnd(r.to), ...r.shops);
  for (const x of rows) { x.got = x.fact_qty ?? x.qty; x.diff = Math.round((x.got - x.qty) * 1000) / 1000; x.supply_sum = Math.round(x.got * x.supply); x.retail_sum = Math.round(x.got * x.retail); x.diff_sum = Math.round(x.diff * x.supply); }
  return rows;
};
const DOC_COLS = [t('at', 'Date', { type: 'date' }), t('number', 'No.'), t('shop', 'Shop')];
const DOC_SUMS = [q('got', 'Quantity'), m('supply_sum', 'At supply price', { cost: true }), m('retail_sum', 'At retail price')];

/** Stock of every product at the end of a day, rebuilt from the movement ledger. */
const stockAt = (db: Db, before: string, shops: string[]) =>
  db.all(`SELECT product_id, SUM(qty) qty FROM movements WHERE at<? AND shop_id IN(${marks(shops)}) GROUP BY product_id`, before, ...shops);

export const REPORTS: Record<string, { title: string; section: string; run: (db: Db, r: Range) => Report }> = {
  summary: {
    title: 'Shop summary', section: 'Shop', run: (db, r) => {
      const period = r.group === 'hour' ? `strftime('%H:00',x.at,${TZ})` : r.group === 'month' ? `strftime('%Y-%m',x.at,${TZ})` : `date(x.at,${TZ})`;
      return saleGroup(db, r, 'period, x.shop_id', `${period} period, x.shop_id, s.name shop`, 'JOIN shops s ON s.id=x.shop_id', [t('period', 'Period'), t('shop', 'Shop')], 'period');
    },
  },
  transactions: {
    title: 'Transactions', section: 'Shop', run: (db, r) => done(
      [t('at', 'Date', { type: 'date' }), t('number', 'No.'), t('type', 'Type'), t('shop', 'Shop'), t('customer', 'Customer'), t('cashier', 'Cashier'), m('subtotal', 'Sales before discount'), m('discount', 'Discounts'), m('total', 'Total'), t('comment', 'Comment')],
      db.all(`SELECT o.*, s.name shop, c.name customer, u.name cashier FROM orders o JOIN shops s ON s.id=o.shop_id JOIN users u ON u.id=o.cashier_id LEFT JOIN customers c ON c.id=o.customer_id WHERE o.at>=? AND o.at<? AND o.shop_id IN(${marks(r.shops)}) ORDER BY o.at DESC`, dayStart(r.from), dayEnd(r.to), ...r.shops)),
  },
  sellers: { title: 'Sellers', section: 'Shop', run: (db, r) => saleGroup(db, r, 'x.seller_id', 'u.name seller', 'LEFT JOIN users u ON u.id=x.seller_id', [t('seller', 'Seller')]) },
  products: { title: 'Sales by product', section: 'Products', run: (db, r) => saleGroup(db, r, 'x.product_id', PRODUCT_SEL, PRODUCT_JOIN, PRODUCT_COLS) },
  categories: { title: 'Sales by category', section: 'Products', run: (db, r) => saleGroup(db, r, 'p.category_id', "COALESCE(c.name,'—') category", PRODUCT_JOIN, [t('category', 'Category')]) },
  brands: { title: 'Sales by brand', section: 'Products', run: (db, r) => saleGroup(db, r, 'p.brand_id', "COALESCE(b.name,'—') brand", PRODUCT_JOIN, [t('brand', 'Brand')]) },
  suppliers: { title: 'Sales by supplier', section: 'Products', run: (db, r) => saleGroup(db, r, 'p.supplier_id', "COALESCE(s.name,'—') supplier", 'JOIN products p ON p.id=x.product_id LEFT JOIN suppliers s ON s.id=p.supplier_id', [t('supplier', 'Supplier')]) },
  performance: {
    title: 'Product performance', section: 'Products', run: (db, r) => {
      const from = dayStart(r.from), to = dayEnd(r.to);
      const begin = new Map(stockAt(db, from, r.shops).map((x) => [x.product_id, x.qty])), end = new Map(stockAt(db, to, r.shops).map((x) => [x.product_id, x.qty]));
      const kinds = (...k: string[]) => `SUM(CASE WHEN kind IN(${k.map((x) => `'${x}'`).join(',')}) THEN qty ELSE 0 END)`;
      const moved = new Map(db.all(`SELECT product_id, ${kinds('import', 'order')} came, ${kinds('order_return')} sent_back, ${kinds('transfer_in', 'transfer_back')} t_in, ${kinds('transfer_out')} t_out, ${kinds('sale')} sold, ${kinds('return')} returned, ${kinds('writeoff')} off, ${kinds('stocktaking', 'sap')} counted
        FROM movements WHERE at>=? AND at<? AND shop_id IN(${marks(r.shops)}) GROUP BY product_id`, from, to, ...r.shops).map((x) => [x.product_id, x]));
      const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000));
      const rows = db.all("SELECT p.id, p.name, p.sku, p.barcode, c.name category, b.name brand FROM products p LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN brands b ON b.id=p.brand_id WHERE p.type='product' AND p.is_variative=0 ORDER BY p.name")
        .map((p) => {
          const x: Row = moved.get(p.id) ?? {};
          const row: Row = { ...p, begin: begin.get(p.id) ?? 0, came: x.came ?? 0, sent_back: -(x.sent_back ?? 0), t_in: x.t_in ?? 0, t_out: -(x.t_out ?? 0), sold: -(x.sold ?? 0), returned: x.returned ?? 0, off: -(x.off ?? 0), counted: x.counted ?? 0, end: end.get(p.id) ?? 0 };
          const net = row.sold - row.returned;
          row.sellout = pct(net, row.begin + row.came + row.t_in);
          row.turnover = net > 0 ? Math.round(((row.begin + row.end) / 2 / net) * days * 10) / 10 : null;
          return row;
        }).filter((x) => x.begin || x.end || moved.has(x.id));
      return done([...PRODUCT_COLS, q('begin', 'Opening stock'), q('came', 'Received'), q('sent_back', 'Returned to supplier'), q('t_in', 'Transferred in'), q('t_out', 'Transferred out'), q('sold', 'Units sold'), q('returned', 'Units returned'), q('off', 'Written off'), q('counted', 'Count corrections'), q('end', 'Closing stock'), { key: 'sellout', label: 'Sell-through, %', type: 'pct' }, q('turnover', 'Turnover, days', { sum: false })], rows);
    },
  },
  stock: {
    title: 'Stock on date', section: 'Products', run: (db, r) => {
      const rows = db.all(`SELECT ${PRODUCT_SEL}, x.qty, ROUND(x.qty*COALESCE(pr.supply,0)) supply_sum, ROUND(x.qty*COALESCE(pr.retail,0)) retail_sum
        FROM (SELECT product_id, shop_id, SUM(qty) qty FROM movements WHERE at<? AND shop_id IN(${marks(r.shops)}) GROUP BY product_id, shop_id HAVING ABS(SUM(qty))>0.0001) x ${PRODUCT_JOIN} LEFT JOIN prices pr ON pr.product_id=x.product_id AND pr.shop_id=x.shop_id`, dayEnd(r.to), ...r.shops);
      const by = new Map<string, Row>();
      for (const x of rows) { const k = x.barcode ?? x.name, o = by.get(k); if (o) { o.qty += x.qty; o.supply_sum += x.supply_sum; o.retail_sum += x.retail_sum; } else by.set(k, { ...x }); }
      return done([...PRODUCT_COLS, q('qty', 'Quantity'), m('supply_sum', 'At supply price', { cost: true }), m('retail_sum', 'At retail price')], [...by.values()].sort((a, b) => a.name.localeCompare(b.name)));
    },
  },
  abc: {
    title: 'ABC analysis', section: 'Products', run: (db, r) => {
      const base = saleGroup(db, r, 'x.product_id', PRODUCT_SEL, PRODUCT_JOIN, PRODUCT_COLS).rows.filter((x) => x.net > 0);
      const total = base.reduce((s, x) => s + x.net, 0); let run = 0;
      for (const x of base) { x.share = pct(x.net, total); x.cls = run < total * 0.8 ? 'A' : run < total * 0.95 ? 'B' : 'C'; run += x.net; x.cumulative = pct(run, total); }
      return done([t('cls', 'Class'), ...PRODUCT_COLS, q('sold', 'Units sold'), m('net', 'Net revenue'), { key: 'share', label: 'Share, %', type: 'pct' }, { key: 'cumulative', label: 'Cumulative, %', type: 'pct' }], base);
    },
  },
  imports: { title: 'Received goods', section: 'Warehouse', run: (db, r) => done([...DOC_COLS, t('supplier', 'Supplier'), t('name', 'Product'), t('barcode', 'Barcode'), ...DOC_SUMS], documents(db, r, "'import','order'")) },
  order_returns: { title: 'Returns to suppliers', section: 'Warehouse', run: (db, r) => done([...DOC_COLS, t('supplier', 'Supplier'), t('name', 'Product'), t('barcode', 'Barcode'), ...DOC_SUMS], documents(db, r, "'order_return'")) },
  transfers: { title: 'Transfers', section: 'Warehouse', run: (db, r) => done([...DOC_COLS, t('to_shop', 'To shop'), t('name', 'Product'), t('barcode', 'Barcode'), q('qty', 'Sent'), ...DOC_SUMS], documents(db, r, "'transfer'")) },
  writeoffs: { title: 'Write-offs', section: 'Warehouse', run: (db, r) => done([...DOC_COLS, t('reason', 'Reason'), t('user', 'Employee'), t('name', 'Product'), ...DOC_SUMS], documents(db, r, "'writeoff'")) },
  stocktaking: { title: 'Stocktaking results', section: 'Warehouse', run: (db, r) => done([...DOC_COLS, t('name', 'Product'), q('qty', 'Expected'), q('got', 'Counted'), q('diff', 'Difference'), m('diff_sum', 'Difference at supply price', { cost: true })], documents(db, r, "'stocktaking'")) },
  customers: {
    title: 'Customers', section: 'Customers', run: (db, r) => saleGroup(db, r, 'x.customer_id', "c.name customer, c.phone, CASE WHEN c.created_at>='" + dayStart(r.from) + "' THEN 'New' ELSE 'Returning' END kind", 'JOIN customers c ON c.id=x.customer_id', [t('customer', 'Customer'), t('phone', 'Phone'), t('kind', 'New or returning')]),
  },
  purchases: {
    title: 'Customer purchases', section: 'Customers', run: (db, r) => done(
      [t('at', 'Date', { type: 'date' }), t('number', 'No.'), t('customer', 'Customer'), t('phone', 'Phone'), t('name', 'Product'), t('category', 'Category'), t('brand', 'Brand'), q('sold', 'Units sold'), q('returned', 'Units returned'), m('net', 'Net revenue')],
      db.all(`SELECT x.*, o.number, cu.name customer, cu.phone, ${PRODUCT_SEL} FROM (${LINES} WHERE o.at>=? AND o.at<? AND o.shop_id IN(${marks(r.shops)})) x JOIN orders o ON o.id=x.order_id JOIN customers cu ON cu.id=x.customer_id ${PRODUCT_JOIN} ORDER BY x.at DESC`, dayStart(r.from), dayEnd(r.to), ...r.shops)),
  },
  segments: {
    title: 'Customer segments (RFM)', section: 'Customers', run: (db, r) => {
      const end = Date.parse(dayEnd(r.to));
      const rows = db.all(`SELECT c.name customer, c.phone, MAX(CASE WHEN o.type<>'RETURN' AND o.void_at IS NULL THEN o.at END) last, SUM(o.type<>'RETURN' AND o.void_at IS NULL) visits, SUM(o.total) spent FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.at<? AND o.shop_id IN(${marks(r.shops)}) GROUP BY c.id HAVING visits>0 ORDER BY spent DESC`, dayEnd(r.to), ...r.shops);
      for (const x of rows) {
        x.days = Math.floor((end - Date.parse(x.last)) / 86_400_000);
        x.segment = x.days <= 30 ? (x.visits >= 4 ? 'Loyal' : x.visits >= 2 ? 'Promising' : 'New') : x.days <= 90 ? (x.visits >= 4 ? 'Needs attention' : 'Cooling') : x.visits >= 4 ? 'At risk' : 'Lost';
      }
      return done([t('segment', 'Segment'), t('customer', 'Customer'), t('phone', 'Phone'), t('last', 'Last visit', { type: 'date' }), q('days', 'Days since visit', { sum: false }), q('visits', 'Visits'), m('spent', 'Total spent')], rows);
    },
  },
  debts: {
    title: 'Customer debts', section: 'Customers', run: (db, r) => done(
      [t('at', 'Date', { type: 'date' }), t('customer', 'Customer'), t('phone', 'Phone'), t('due_date', 'Due date'), m('amount', 'Debt'), m('paid', 'Repaid'), m('cancelled', 'Cancelled by returns'), m('left', 'Left to pay')],
      db.all(`SELECT d.*, c.name customer, c.phone FROM debts d JOIN customers c ON c.id=d.customer_id WHERE d.at>=? AND d.at<? AND d.shop_id IN(${marks(r.shops)}) ORDER BY d.at DESC`, dayStart(r.from), dayEnd(r.to), ...r.shops).map((x) => ({ ...x, left: debtLeft(x) }))),
  },
  promos: {
    title: 'Promotion results', section: 'Marketing', run: (db, r) => done(
      [t('promo', 'Promotion'), t('code', 'Promo code'), q('receipts', 'Receipts'), q('sold', 'Units sold'), m('given', 'Discount given'), m('net', 'Net revenue')],
      db.all(`SELECT p.name promo, p.code, COUNT(DISTINCT x.order_id) receipts, SUM(x.sold) sold, SUM(x.promo_sum) given, SUM(x.net) net FROM (${LINES} WHERE i.promo_id IS NOT NULL AND o.at>=? AND o.at<? AND o.shop_id IN(${marks(r.shops)})) x JOIN promos p ON p.id=x.promo_id GROUP BY p.id ORDER BY net DESC`, dayStart(r.from), dayEnd(r.to), ...r.shops)),
  },
  pnl: {
    title: 'Profit and loss', section: 'Finance', run: (db, r) => {
      const a = [dayStart(r.from), dayEnd(r.to), ...r.shops], s = marks(r.shops);
      const x = derive(db.get(`SELECT ${SUMS} FROM (${LINES} WHERE o.at>=? AND o.at<? AND o.shop_id IN(${s})) x`, ...a)!);
      const cats = db.all(`SELECT f.name, f.kind, SUM(o.amount) a FROM cash_ops o JOIN fin_categories f ON f.id=o.category_id JOIN cashboxes b ON b.id=o.cashbox_id WHERE o.kind IN('income','expense') AND o.at>=? AND o.at<? AND b.shop_id IN(${s}) GROUP BY f.id ORDER BY ABS(a) DESC`, ...a);
      const off = -db.get(`SELECT COALESCE(SUM(qty*supply),0) a FROM movements WHERE kind='writeoff' AND at>=? AND at<? AND shop_id IN(${s})`, ...a)!.a;
      const counted = db.get(`SELECT COALESCE(SUM(qty*supply),0) a FROM movements WHERE kind='stocktaking' AND at>=? AND at<? AND shop_id IN(${s})`, ...a)!.a;
      const sum = (k: string) => cats.filter((c) => c.kind === k).reduce((t, c) => t + c.a, 0);
      const net = x.net ?? 0, cost = x.cost ?? 0;
      const line = (row: string, amount: number, bold = false, own = false) => ({ row, amount: Math.round(amount) || 0, bold, own });
      const rows = [
        line('Sales before discount', x.gross ?? 0), line('Discounts', -(x.discount ?? 0)), line('Returns', -(x.returned_sum ?? 0)), line('Net revenue', net, true),
        line('Cost of goods', -cost), line('Gross profit', net - cost, true),
        ...cats.filter((c) => c.kind === 'income').map((c) => line(c.name, c.a, false, true)),
        ...cats.filter((c) => c.kind === 'expense').map((c) => line(c.name, c.a, false, true)),
        line('Write-offs', -off), line('Stocktaking differences', counted),
        line('Net profit', net - cost + sum('income') + sum('expense') - off + counted, true),
      ];
      return { columns: [t('row', 'Item'), m('amount', 'Amount', { sum: false })], rows };
    },
  },
  cashflow: {
    title: 'Money movements', section: 'Finance', run: (db, r) => done(
      [t('at', 'Date', { type: 'date' }), t('kind', 'Operation'), t('shop', 'Shop'), t('cashbox', 'Till'), t('payment', 'Payment type'), t('category', 'Category'), m('in', 'Money in'), m('out', 'Money out'), t('user', 'Employee'), t('comment', 'Comment')],
      db.all(`SELECT o.at, 'op.'||o.kind kind, s.name shop, b.name cashbox, p.name payment, COALESCE(f.name, sp.name) category, MAX(o.amount,0) "in", MAX(-o.amount,0) "out", u.name user, o.comment
        FROM cash_ops o JOIN cashboxes b ON b.id=o.cashbox_id JOIN shops s ON s.id=b.shop_id JOIN payment_types p ON p.id=o.payment_type_id LEFT JOIN fin_categories f ON f.id=o.category_id LEFT JOIN suppliers sp ON sp.id=o.supplier_id JOIN users u ON u.id=o.user_id
        WHERE o.at>=? AND o.at<? AND b.shop_id IN(${marks(r.shops)}) ORDER BY o.at DESC`, dayStart(r.from), dayEnd(r.to), ...r.shops)),
  },
};

export function runReport(db: Db, name: string, r: Range, seeCost: boolean): Report & { title: string } {
  const def = Object.hasOwn(REPORTS, name) ? REPORTS[name] : null;
  if (!def) throw new AppError('Unknown report', 404);
  if (name === 'pnl' && !seeCost) throw new AppError('You do not have permission for this', 403);
  const out = def.run(db, r);
  if (!seeCost) {
    const hidden = out.columns.filter((c) => c.cost).map((c) => c.key);
    out.columns = out.columns.filter((c) => !c.cost);
    for (const row of [...out.rows, out.totals ?? {}]) { for (const k of hidden) delete row[k]; delete row.supply; delete row.cost; delete row.profit; delete row.margin; }
  }
  return { title: def.title, ...out };
}

export function dashboard(db: Db, r: Range, seeCost: boolean) {
  const from = dayStart(r.from), to = dayEnd(r.to), s = marks(r.shops), span = Date.parse(to) - Date.parse(from);
  const head = (a: string, b: string) => {
    const x = derive(db.get(`SELECT ${SUMS} FROM (${LINES} WHERE o.at>=? AND o.at<? AND o.shop_id IN(${s})) x`, a, b, ...r.shops)!);
    const c = db.get(`SELECT COUNT(DISTINCT o.customer_id) n, COUNT(DISTINCT CASE WHEN c.created_at>=? THEN c.id END) fresh FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.at>=? AND o.at<? AND o.shop_id IN(${s})`, a, a, b, ...r.shops)!;
    return { net: x.net ?? 0, profit: seeCost ? x.profit ?? 0 : null, receipts: x.receipts ?? 0, average: x.average, sold: x.sold ?? 0, customers: c.n, new_customers: c.fresh };
  };
  const hourly = r.from === r.to;
  return {
    by_shop: db.all(`SELECT ${hourly ? `strftime('%H',at,${TZ})` : `date(at,${TZ})`} k, shop_id, SUM(net) v FROM (${LINES} WHERE o.at>=? AND o.at<? AND o.shop_id IN(${s})) GROUP BY k, shop_id`, from, to, ...r.shops),
    now: head(from, to), before: head(new Date(Date.parse(from) - span).toISOString(), from), hourly,
    series: db.all(`SELECT ${hourly ? `strftime('%H',at,${TZ})` : `date(at,${TZ})`} k, SUM(net) v FROM (${LINES} WHERE o.at>=? AND o.at<? AND o.shop_id IN(${s})) GROUP BY k ORDER BY k`, from, to, ...r.shops),
    top: db.all(`SELECT p.name, SUM(x.net) v, SUM(x.sold-x.returned) n FROM (${LINES} WHERE o.at>=? AND o.at<? AND o.shop_id IN(${s})) x JOIN products p ON p.id=x.product_id GROUP BY p.id ORDER BY v DESC LIMIT 6`, from, to, ...r.shops),
    sellers: db.all(`SELECT u.name, SUM(x.net) v FROM (${LINES} WHERE o.at>=? AND o.at<? AND o.shop_id IN(${s})) x JOIN users u ON u.id=x.seller_id GROUP BY u.id ORDER BY v DESC LIMIT 6`, from, to, ...r.shops),
    payments: db.all(`SELECT p.name, SUM(o.amount) v FROM cash_ops o JOIN payment_types p ON p.id=o.payment_type_id JOIN cashboxes b ON b.id=o.cashbox_id WHERE o.kind IN('sale','return') AND o.at>=? AND o.at<? AND b.shop_id IN(${s}) GROUP BY p.id ORDER BY v DESC`, from, to, ...r.shops),
    low: db.all(`SELECT p.name, sh.name shop, COALESCE(st.qty,0) qty, p.min_stock FROM products p JOIN shops sh ON sh.id IN(${s}) LEFT JOIN stock st ON st.product_id=p.id AND st.shop_id=sh.id WHERE p.min_stock>0 AND p.archived=0 AND p.is_variative=0 AND p.type='product' AND COALESCE(st.qty,0)<=p.min_stock ORDER BY qty LIMIT 8`, ...r.shops),
    debt: db.get(`SELECT COALESCE(SUM(amount-paid-cancelled),0) v FROM debts WHERE shop_id IN(${s})`, ...r.shops)!.v,
  };
}
