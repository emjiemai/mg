import { RU, UZ, translate } from './words.ts';
export const LANGS = [{ id: 'uz', name: 'O‘zbekcha' }, { id: 'ru', name: 'Русский' }, { id: 'en', name: 'English' }];
const saved = typeof localStorage === 'undefined' ? 'en' : localStorage.getItem('lang') ?? (navigator.language.startsWith('ru') ? 'ru' : navigator.language.startsWith('uz') ? 'uz' : 'en');
export const lang = () => saved;
export const setLang = (l: string) => localStorage.setItem('lang', l);
const dict = saved === 'ru' ? RU : saved === 'uz' ? UZ : null;
const OPS: Record<string, string> = { 'log.login': 'Signed in', 'log.backup': 'Backup downloaded', 'log.password.change': 'Password changed', 'log.held.delete': 'Held receipt deleted', 'log.role.save': 'Role saved', 'log.user.save': 'Employee saved', 'log.user.delete': 'Employee deleted', 'log.product.create': 'Product created', 'log.shift.close': 'Shift closed', 'log.sale.offline_difference': 'Offline sale: money taken differs from the price',
  'log.sap.on': 'SAP switched on', 'log.sap.off': 'SAP switched off', 'log.sap.codes': 'SAP code changed', 'log.sap.pull': 'Products loaded from SAP', 'log.sap.numbers': 'Serial and batch numbers loaded from SAP', 'log.sap.skip': 'Marked as entered in SAP', 'log.money.income': 'Income', 'log.money.expense': 'Expense', 'log.money.supplier_pay': 'Paid to supplier', 'log.money.collection': 'Cash collected', 'log.money.transfer': 'Move money', 'op.sale': 'Sales', 'op.return': 'Refunds', 'op.debt_repay': 'Debt repaid', 'op.supplier_pay': 'Paid to supplier', 'op.income': 'Income', 'op.expense': 'Expense', 'op.transfer_out': 'Moved out', 'op.transfer_in': 'Moved in', 'op.collection': 'Cash collected', 'op.gift_sale': 'Gift card sold',
  'mv.import': 'Import', 'mv.order': 'Purchase order', 'mv.order_return': 'Returned to supplier', 'mv.transfer_out': 'Transfer out', 'mv.transfer_in': 'Transfer in', 'mv.transfer_back': 'Transfer returned', 'mv.sale': 'Sale', 'mv.return': 'Return', 'mv.writeoff': 'Write-off', 'mv.stocktaking': 'Stocktaking', 'mv.sap': 'Loaded from SAP' };
const DOCS: Record<string, string> = { import: 'Import', order: 'Purchase order', order_return: 'Returned to supplier', transfer: 'Transfer', writeoff: 'Write-off', stocktaking: 'Stocktaking', repricing: 'Repricing' }, DONE: Record<string, string> = { send: 'Sent', finish: 'Finished', cancel: 'Cancelled' };
/** Texts are written in English in the code and looked up here; a missing one stays English. */
export function t(s: string): string {
  if (typeof s !== 'string') return s;
  const doc = /^log\.(\w+)\.(send|finish|cancel)$/.exec(s);
  if (doc) return `${t(DOCS[doc[1]!] ?? doc[1]!)}: ${t(DONE[doc[2]!]!).toLowerCase()}`;
  const key = OPS[s] ?? s;
  return dict ? translate(key, dict) : key;
}
export const NAMED = [OPS, DOCS, DONE].flatMap((x) => Object.values(x));
