export const PERMISSIONS = {
  Sales: { 'sales.sell': 'Make sales', 'sales.return': 'Returns and exchanges', 'sales.discount': 'Give manual discounts', 'sales.debt': 'Sell on credit', 'sales.history': 'View all sales', 'shift.manage': 'Open and close shifts' },
  Products: { 'products.view': 'View catalog', 'products.edit': 'Edit catalog', 'products.cost': 'See supply prices' },
  Warehouse: { 'stock.view': 'View warehouse documents', 'stock.import': 'Imports and purchase orders', 'stock.transfer': 'Transfers', 'stock.writeoff': 'Write-offs', 'stock.count': 'Stocktaking', 'stock.reprice': 'Repricing' },
  Customers: { 'customers.view': 'View customers', 'customers.edit': 'Edit customers', 'debts.manage': 'Manage customer debts' },
  Marketing: { 'marketing.manage': 'Promotions, loyalty and gift cards' },
  Finance: { 'finance.view': 'View money operations', 'finance.edit': 'Record money operations' },
  Reports: { 'reports.view': 'Dashboard and reports' },
  Settings: { 'settings.manage': 'Shops, employees and settings' },
} as const;
export const ALL_PERMISSIONS: string[] = Object.values(PERMISSIONS).flatMap((g) => Object.keys(g));
