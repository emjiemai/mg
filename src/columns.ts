/** Column names of an import file: the Russian ones of public/template.xlsx, and the English ones of the catalog export. */
export const FIELDS = ['name', 'barcode', 'sku', 'category', 'brand', 'supplier', 'unit', 'supply', 'retail', 'qty'];

const RUSSIAN: Record<string, string> = {
  'наименование': 'name', 'артикул': 'sku', 'баркод': 'barcode', 'кол-во': 'qty', 'цена поставки (usd)': 'supply_usd', 'розничная цена (uzs)': 'retail',
  'серийный номер': 'serial', 'серийные номера': 'serial', 'партийный номер': 'batch', 'номер партии': 'batch', 'партия': 'batch', 'serial number': 'serial', 'batch number': 'batch',
  'категория': 'category', 'бренд': 'brand', 'единица измерения': 'unit', 'поставщик': 'supplier', 'описание': 'description',
};
/** These columns are kept as extra fields of the product, under the same name. */
const EXTRA = ['Код упаковки', 'ИКПУ', 'V_Бокс', 'Местоположение / Номер коробки'];
const UNIT_NAMES: Record<string, string> = { 'шт': 'pcs', 'штука': 'pcs', 'штук': 'pcs', 'dona': 'pcs', 'кг': 'kg', 'г': 'g', 'гр': 'g', 'м': 'm', 'л': 'l', 'уп': 'pack', 'упак': 'pack', 'упаковка': 'pack' };

const clean = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
export const columnKey = (head: string): string => RUSSIAN[clean(head)] ?? clean(head);
/**
 * Reads a number as people type it: 50 000, 50,000 or 50.000,5. In so‘m three digits after one separator are thousands.
 * For dollars and quantities 1,500 could be either, so it is refused; a dot is always the decimal point there, as in Excel files.
 */
export function number(text: string, soum: boolean): string {
  const s = text.replace(/\s/g, ''), dot = s.lastIndexOf('.'), comma = s.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) return dot > comma ? s.replaceAll(',', '') : s.replaceAll('.', '').replace(',', '.');
  if (/^[1-9]\d{0,2}([.,]\d{3})+$/.test(s)) {
    const whole = s.replace(/[.,]/g, '');
    if (soum || s.split(/[.,]/).length > 2) return whole;
    if (comma >= 0) throw new Error(`${s} can be read in two ways. Write ${whole} or ${Number(s.replace(',', '.'))}`);
  }
  return s.replace(',', '.');
}

export type ImportRow = Record<string, string> & { traits?: any };

/** The first row holds the column names; unknown columns are ignored. */
export function parseRows([head = [], ...body]: string[][]): ImportRow[] {
  const keys = head.map((h) => EXTRA.find((x) => clean(x) === clean(h)) ?? columnKey(h));
  if (!keys.includes('name') || !keys.includes('retail')) throw new Error('The first row must contain the column names from the template');
  return body.map((cells, n) => {
    const row: ImportRow = {}, traits: Record<string, string> = {};
    keys.forEach((k, i) => {
      const v = (cells[i] ?? '').trim();
      if (EXTRA.includes(k)) { if (v) traits[k] = v; }
      else if (FIELDS.includes(k) || k === 'supply_usd' || k === 'description' || k === 'serial' || k === 'batch') row[k] = v;
    });
    for (const k of ['supply', 'supply_usd', 'retail', 'qty']) if (row[k]) {
      try { row[k] = number(row[k]!, k === 'supply' || k === 'retail'); } catch (e) { throw new Error(`Row ${n + 2}: ${(e as Error).message}`); }
    }
    if (row.unit) { const u = clean(row.unit).replace(/\.$/, ''); row.unit = UNIT_NAMES[u] ?? u; }
    if (Object.keys(traits).length) row.traits = traits;
    return row;
  });
}

/** The system keeps money in so‘m, so supply prices in dollars are converted on loading. */
export const inSoum = (rows: ImportRow[], rate: number): ImportRow[] => rows.map(({ supply_usd, ...r }, i) => {
  if (!supply_usd) return r as ImportRow;
  const usd = Number(supply_usd);
  if (!(usd >= 0)) throw new Error(`Row ${i + 2}: supply must be a number`);
  return { ...r, supply: String(Math.round(usd * rate * 100) / 100) } as ImportRow;
});
