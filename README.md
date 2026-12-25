# EMG pos

A shop system for several shops: till, stock, customers, promotions, money and reports. It works in a browser on a computer or phone, can be installed as an app, and the till keeps selling without a connection. Interface languages: Uzbek, Russian, English.

It copies what BILLZ does, not its code, texts or images. [docs/billz-comparison.md](docs/billz-comparison.md) lists what matches, what differs and what is missing.

## Contents

- [Status](#status)
- [Quick start](#quick-start)
- [Screens](#screens)
- [Features](#features)
- [Business rules](#business-rules)
- [Garmin and Primus](#garmin-and-primus)
- [Roles and permissions](#roles-and-permissions)
- [Reports](#reports)
- [Offline selling](#offline-selling)
- [Configuration](#configuration)
- [Online, on Render](#online-on-render)
- [SAP Business One](#sap-business-one)
- [Connecting SAP through Admin Bot](#connecting-sap-through-admin-bot)
- [Your data](#your-data)
- [Security](#security)
- [Architecture](#architecture)
- [Database](#database)
- [API](#api)
- [Development](#development)
- [Limits](#limits)

## Status

- The server has every area below. **The current menu does not show all of them yet**, see [Screens](#screens).
- SAP is tested only against a pretend SAP written for this project, never a real one.
- Receipts printed here are **not fiscal receipts**.
- Card and wallet payments (Uzcard, Humo, Click, Payme) are recorded by the cashier. Nothing is charged.
- The repository has no licence file.

## Quick start

Needs Node.js 24, 25 or 26.

```
npm install
npm run build
npm start
```

Open http://localhost:4173 and create the owner account: company, first shop, your name, login and a password of at least 8 characters.

The first run creates one till (`Till 1`), five payment types (Cash, Uzcard, Humo, Click, Payme), income and expense categories, a 1% cashback programme and three roles: Owner, Manager and Seller. Primus is set up at the same time, see [Garmin and Primus](#garmin-and-primus).

### Sample data

```
npm run demo
```

This builds nothing, so run `npm run build` first. It writes `data/demo.db` and `data/demo-primus.db`, recreates them every time, never touches `data/shop.db` or `data/primus.db`, and uses a pretend SAP. It has two shops, about 45 days of sales, 36 customers and debts. The password for every demo login is `demo-demo`:

| Login | Role | Shops |
|---|---|---|
| `demo` | Owner: everything, in Garmin and Primus | All |
| `manager` | Manager: everything except Settings | All |
| `aziza` | Seller | Chilonzor |
| `bekzod` | Seller | Yunusobod |
| `dilnoza` | Seller | All |
| `pmanager` | Manager in Primus | All |
| `pseller` | Seller in Primus | All |

## Screens

### In the menu

| Menu | Page | Address | Needs the right |
|---|---|---|---|
| Dashboard | Dashboard | `#/home` | `reports.view` |
| Products | Catalog | `#/products` | `products.view` |
| | Stock: quantity of each product in each warehouse | `#/products/stock` | `stock.view` |
| | Categories (with brands and extra fields) | `#/products/categories` | `products.edit` |
| | Import | `#/products/import` | `stock.import` |
| | Orders and order returns | `#/products/orders` | `stock.import` |
| | Stocktaking | `#/products/inventory` | `stock.count` |
| | Transfer | `#/products/transfer` | `stock.transfer` |
| Sales | New sale (the till) | `#/sales/new` | `sales.sell` |
| | All sales | `#/sales/all` | `sales.history` or `sales.return` |
| | Cash operations | `#/sales/cash` | `finance.view` |
| Customers | Customers | `#/customers` | `customers.view` |
| Notifications | Transfers between shops: sent, received, cancelled | `#/notifications` | owner |
| Cash desk | Daily cash sheet: opened and closed by a seller, signed by the owner for good | `#/kassa` | `sales.sell`, signing: owner |
| Settings | Settings | `#/settings` | `settings.manage` |
| (your name) | My account | `#/account` | anyone signed in |

On a phone the bottom bar holds Dashboard, Catalog, New sale, All sales and Menu.

### Built, but not in the menu yet

The code and the server side exist, but no menu item opens them:

| Screen | Code | What you cannot do from the interface meanwhile |
|---|---|---|
| Marketing | `src/marketing.tsx` | Set up promotions, promo codes, loyalty levels and gift cards |
| Reports | `Reports` in `src/reports.tsx` | Open the report list |
| Suppliers | `SuppliersPage` in `src/warehouse.tsx` | See supplier balances and pay a supplier. New suppliers can still be added from an import or order |
| Write-offs, repricing | `DocsPage` in `src/warehouse.tsx` | Make these documents |

To bring one back, add it to `NAV` in `src/main.tsx`.

### Keyboard shortcuts at the till

| Key | Does |
|---|---|
| `/` | Search for a product |
| `J` | Choose the customer |
| `K` | Enter a discount |
| `L` | Pay |
| `O` | Hold the receipt |

## Features

| Area | What works |
|---|---|
| Till | Search, barcode scanner, camera scan where the browser supports it, manual discounts per line and per receipt, promo codes, held receipts, split payment, change, sale on credit, cashback, gift cards, receipt printing, selling offline |
| Returns | Full, partial and exchange, from the original receipt. The seller has to write why |
| Wrong sales | Never deleted. Cancelled with a required reason; the receipt keeps the reason, who did it and when. Goods and money go back through a full return dated today. Only the owner can do it |
| All sales | Grouped by day, search by number, customer or phone, totals by payment type, printable report |
| Products | Products, services, bundles, variations, up to 10 photos, price per shop, low-stock warning, filters, Excel export, price tags (58 × 40 mm) with EAN-13 barcodes |
| File import | XLSX, CSV, TSV or TXT, into stock at once or into a draft order. Missing barcodes and SKUs can be generated. If one row is wrong, nothing is loaded |
| Warehouse | Imports, purchase orders, returns to suppliers, transfers, write-offs, stocktaking (full or partial, by scanning or by hand), repricing, supplier balances |
| Customers | Profile, history, tags, notes, debts and repayments, passport or ID copies (photo or PDF, up to 5 files of 5 MB) |
| Marketing | 7 promotion types, promo codes, discount and cashback programmes with levels, gift cards |
| Money | Income, expenses, supplier payments, cash collection, moves between tills |
| Reports | Dashboard and 22 reports |
| Settings | Company, VAT, receipt text, shops, tills, employees, roles, payment types, activity log, backup |
| My account | Change your password, sign out other devices |

The file import template is [public/template.xlsx](public/template.xlsx). `НАИМЕНОВАНИЕ` and `РОЗНИЧНАЯ ЦЕНА (UZS)` are required:

`НАИМЕНОВАНИЕ`, `АРТИКУЛ`, `БАРКОД`, `КОЛ-ВО`, `ЦЕНА ПОСТАВКИ (USD)`, `РОЗНИЧНАЯ ЦЕНА (UZS)`, `Код упаковки`, `ИКПУ`, `КАТЕГОРИЯ`, `БРЕНД`, `ЕДИНИЦА ИЗМЕРЕНИЯ`, `ПОСТАВЩИК`, `ОПИСАНИЕ`, `V_Бокс`, `Местоположение / Номер коробки`

Two optional columns: `СЕРИЙНЫЙ НОМЕР` (one for each unit, separated by commas) and `ПАРТИЙНЫЙ НОМЕР` (one batch, or several with quantities: `A12:5, B7:3`).

Supply prices in dollars are converted to so‘m with the rate entered when loading. `Код упаковки`, `ИКПУ`, `V_Бокс` and the box number become extra fields of the product. Description and extra fields are saved for new products only. The English names of the catalog export (`name`, `barcode`, …, `supply` in so‘m, `retail`, `qty`) work too.

Units: `pcs`, `kg`, `g`, `m`, `l`, `pack`.

### Promotion types

| Type | Meaning |
|---|---|
| Percentage off | Every chosen product gets this discount |
| Special price | Every chosen product costs this much |
| Buy some, get some (1+1=3) | In every full set, the cheapest items get the discount |
| More items, bigger discount | Grows with the number of chosen products in the receipt |
| By receipt total | Depends on the total before discounts |
| By quantity of one product | Depends on how many of the same product are bought |
| By items in the receipt | Depends on how many items the whole receipt has |

A promotion can be limited to dates, shops, products, categories or a promo code.

## Business rules

- Money is in whole so‘m only. Quantities have up to three decimals.
- Prices include VAT.
- No discount applies by itself. A discount is what the seller types: by hand, or as a promo code. Promotions without a code and loyalty discount programmes are not applied. Manual discounts come after a promo code.
- The cost of goods is the weighted average of supply prices.
- A return first takes back the cashback part, then reduces the customer's debt, and only then gives money.
- There are no cash shifts on the screens. The server files each sale under a shift it opens by itself.
- Stock cannot go below zero, except for offline sales and stocktaking.
- A held receipt reserves its goods until it is finished or deleted.
- A transfer leaves the sending shop when sent. If less arrives, the rest goes back to the sending shop.
- In a full stocktaking, anything not counted is set to zero.
- A gift card counts as revenue when it is spent, not when it is sold.
- Reports use Uzbekistan time (UTC+5).

## Garmin and Primus

The system holds two divisions. Each has its own database file, with its own shops, products, stock, customers, sales, reports, employees, payment types and settings, so nothing of one can appear in the other.

- An owner sees both and switches at the top of the menu. The account is kept in the Garmin file and copied to Primus without its password.
- A manager or seller works in the division they were added in. The server refuses the other one.
- A login can be used only once in both divisions, and everyone signs in on the same page.
- What was recorded before the split belongs to Garmin. Primus starts with one shop called Primus, no products and the laundry categories.
- An offline sale is sent to the division it was made in.

Requests name the division in the `X-Division` header or `?division=`. Without it, the server uses the person's own division, Garmin for an owner.

## Roles and permissions

| Right | Meaning | Owner | Manager | Seller |
|---|---|:-:|:-:|:-:|
| `sales.sell` | Make sales | ✓ | ✓ | ✓ |
| `sales.return` | Returns and exchanges | ✓ | ✓ | ✓ |
| `sales.discount` | Give manual discounts | ✓ | ✓ | |
| `sales.debt` | Sell on credit | ✓ | ✓ | |
| `sales.history` | View all sales | ✓ | ✓ | ✓ |
| `products.view` | View catalog | ✓ | ✓ | ✓ |
| `products.edit` | Edit catalog | ✓ | ✓ | |
| `products.cost` | See supply prices | ✓ | ✓ | |
| `stock.view` | View warehouse documents | ✓ | ✓ | |
| `stock.import` | Imports and purchase orders | ✓ | ✓ | |
| `stock.transfer` | Transfers | ✓ | ✓ | |
| `stock.writeoff` | Write-offs | ✓ | ✓ | |
| `stock.count` | Stocktaking | ✓ | ✓ | |
| `stock.reprice` | Repricing | ✓ | ✓ | |
| `customers.view` | View customers | ✓ | ✓ | ✓ |
| `customers.edit` | Edit customers | ✓ | ✓ | ✓ |
| `debts.manage` | Manage customer debts | ✓ | ✓ | |
| `marketing.manage` | Promotions, loyalty and gift cards | ✓ | ✓ | |
| `finance.view` | View money operations | ✓ | ✓ | |
| `finance.edit` | Record money operations | ✓ | ✓ | |
| `reports.view` | Dashboard and reports | ✓ | ✓ | |
| `settings.manage` | Shops, employees and settings | ✓ | | |

Only an owner can also sign the cash day, cancel a sale, see notifications and SAP, and download a backup.

In older data Cashier becomes Seller when the server starts. Storekeeper is removed once no employee has it: give those people another role in Settings.

Roles can be changed and added. An employee can be limited to some shops. The server checks every right, not only the screens.

## Reports

Every report returns a table and can be limited by dates and shop. Supply prices, cost and profit are hidden without `products.cost`.

| Section | Reports |
|---|---|
| Shop | Shop summary, Transactions, Sellers |
| Products | Sales by product, by category, by brand, by supplier, Product performance, Stock on date, ABC analysis |
| Warehouse | Received goods, Returns to suppliers, Transfers, Write-offs, Stocktaking results |
| Customers | Customers, Customer purchases, Customer segments (RFM), Customer debts |
| Marketing | Promotion results |
| Finance | Profit and loss, Money movements |

The Dashboard compares the chosen period with the one before it: net revenue, gross profit, receipts, average receipt, units, new customers, top products and sellers, payment types, low stock and total debt.

## Offline selling

- The till keeps the interface, the catalog and the open receipt on the device.
- A sale made without a connection is queued and sent when the connection returns. Sending twice does not record it twice.
- Offline sales cannot use returns, cashback, gift cards or credit.
- The server always accepts the money that was really taken, even if a price changed meanwhile (this is written to the activity log) or stock goes below zero.
- Each queued sale is sent only while the employee who made it is signed in.

## Configuration

All settings are environment variables. None is required on your own computer.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4173` | Port of the web server |
| `HOST` | `127.0.0.1` (`0.0.0.0` on Render) | Who can connect |
| `DB_FILE` | `data/shop.db` | The Garmin database file. Primus is `primus.db` in the same folder |
| `SETUP_CODE` | none | If set, needed to create the owner account |
| `REPORT_BOT_TOKEN` | none | Telegram bot token for "Report to developer" messages |
| `REPORT_CHAT_ID` | none | Telegram chat that receives them. Without both, reports are only saved |
| `RENDER` | set by Render | Online mode: `DB_FILE` and `SETUP_CODE` become required |
| `SAP_URL` | none | Service Layer address, such as `https://sap.example.com:50000` |
| `SAP_COMPANY` | none | SAP company database |
| `SAP_USER`, `SAP_PASSWORD` | none | SAP user for EMG pos. The four `SAP_*` settings are for Garmin |
| `PRIMUS_SAP_URL`, `PRIMUS_SAP_COMPANY`, `PRIMUS_SAP_USER`, `PRIMUS_SAP_PASSWORD` | none | The same for Primus |

### Phones and other tills

By default only this computer can connect. To open it to the shop network:

```
$env:HOST='0.0.0.0'; npm start
```

Then open `http://<this computer's address>:4173` on the other devices. Over plain `http`, browsers do not allow installing the app, the camera scanner, or opening the till without a connection on those devices, and passwords travel unencrypted. For real use put it behind HTTPS.

## Online, on Render

[render.yaml](render.yaml) describes everything:

| | |
|---|---|
| Service | One web service, `mg`, in Frankfurt |
| Plan | `0.5c-512mb` with a 5 GB disk at `/var/data` |
| Node | 24.24.0 |
| Build | `npm ci --include=dev && npm test && npm run build` |
| Start | `npm start` |
| Health check | `/api/state` |

It needs a paid plan (in December 2026: $7 a month, plus $0.25 per GB of disk). **The free plan cannot be used: it has no disk, so every restart would delete the data.**

1. Push this folder to a GitHub repository. Make it private if the code should not be public.
2. In Render: New → Blueprint, choose the repository, Apply.
3. When it is live, open the service → Environment and copy `SETUP_CODE`.
4. Open the `onrender.com` address, enter the code and create the owner account. Add employees in Settings.

Every later push to the main branch updates the site. A failing test or build stops the update. The site is unavailable for a few seconds each time. Keep one server only: the data is a file on its disk.

## SAP Business One

EMG pos can send every sale, return, repayment, stock document and money operation to SAP, and load products and prices from it. How each record is booked, and the checklist for a test company: [docs/sap.md](docs/sap.md).

It is off until the server has the `SAP_*` settings and an owner switches it on. **Use a test company first**, and a separate SAP user for EMG pos, not a person's. Owners find the SAP page under Settings, SAP.

- A record and its place in the queue are saved together, so nothing is lost while SAP is away.
- The queue is sent every 5 seconds. Without an answer it retries after 15 seconds, then 1, 5, 15 and 60 minutes.
- Every document carries a unique `MG-…` number, so nothing is booked twice.
- SAP owns product names and prices. EMG pos owns sales.

## Connecting SAP through Admin Bot

This is a second route to SAP, run by a separate service (`mgmg-api`) that reads sales and the catalog from EMG pos. Its code and its full list of questions (`42-mg-sap.md`) are not in this repository, so the steps below have not been verified here.

1. In EMG pos, make a role with only **View all sales** and **View catalog**, and a user with that role.
2. In Render, on `mgmg-api`, set:

   | Setting | Value |
   |---|---|
   | `MG_SHOP_URL` | Address of this EMG pos system |
   | `MG_SHOP_LOGIN`, `MG_SHOP_PASSWORD` | The user from step 1 |
   | `MG_SAP_WAREHOUSES` | Shop name and SAP warehouse pairs, such as `Shop A=WH_01;Shop B=WH_02` |
   | `MG_SAP_CARD_CODE` | The SAP customer for walk-in buyers |
   | `MG_SAP_PRICES_INCLUDE_VAT` | `yes` or `no`. EMG pos treats its prices as including VAT |

3. Type `/mgsap` in Admin Bot.

**Use one route only.** If this one and EMG pos's own [SAP sending](#sap-business-one) are both on, the same sale can be booked twice.

### Payment types and SAP accounts

Built in for this company (`PAYMENTS` in `server/core.ts`), and editable in Settings → Payment types:

| Payment type | SAP account |
|---|---|
| Uzcard | 57221 |
| Visa | 57223 |
| Mastercard | 57204 |
| Unionpay | 57209 |
| Click | 57225 |
| Payme | 57206 |
| Paynet | 57208 |
| Uzum pay | 57227 |
| Cash | Abay 50210, Minor 50220 |
| Cash 999 | Abay 50211, Minor 50221 |
| Humo | not named yet |
| Bank transfer | never sent: accounting enters it by hand |

EMG pos's own SAP sending books each payment to its account. For Admin Bot, every payment in `GET /api/sales` (`pays`) and `GET /api/sales/:id` (`payments`) carries `sap_account`; the bot has to use it.

A receipt paid by bank transfer, fully or in part, is not sent to SAP at all, and neither are its returns and debt repayments. In the sales API such receipts have `sap_by_hand: 1`; **Admin Bot has to skip them**.

Primus has its own accounts:

| Payment type | SAP account |
|---|---|
| Uzcard | 57101 |
| Click | 57155 |
| Payme | 57106 |
| Bank transfer | 51110, kept for reference: like in Garmin, it is not sent |
| Cash | Giyosiddin 50110, Abdukarim 50120 |
| Cash 999 | Giyosiddin 50111, Abdukarim 50121 |
| Others | not named yet |

Primus cash goes to the account of the person who took the money. An employee added in Primus with one of these names gets the accounts by themselves; for anyone, they can be typed in Settings → Employees. If neither the person nor the shop has an account, the record waits on the SAP page.

### Open questions for accounting

1. **Fiscal receipts:** EMG pos's receipts are not fiscal (no online cash register). Where is the fiscal receipt made? This is the biggest tax question.
2. Which SAP documents: one invoice per receipt, or one per shop per day? Does each SAP document create an e-invoice or cost a fee?
3. Are EMG pos prices with VAT or without? Which SAP tax group?
4. Which SAP customer for walk-in buyers, and for named customers?
5. Payments (cash, Uzcard, Humo, Click, Payme): enter them in SAP, or only in 1C? What about credit sales, gift cards and cashback?
6. How are returns entered, and who approves them?
7. Which SAP user posts, and when: each receipt, or once a day after accounting has checked?

## Your data

Garmin and Primus are two files, and a backup needs both.

On Render the data is on the disk at `/var/data/shop.db` and `/var/data/primus.db`. Render keeps a daily snapshot for 7 days. An owner can also download a copy in Settings → Company, once in Garmin and once in Primus; do this weekly and keep it elsewhere.

On your own computer everything is in `data/shop.db`, and **there is no automatic backup.** Use the same button, or stop the server before copying the file (or copy `shop.db`, `shop.db-wal` and `shop.db-shm` together).

The `data/` folder and `.env` are ignored by git.

## Security

- Passwords are stored as salted `scrypt` hashes, at least 8 characters.
- Sessions last 14 days, in an `HttpOnly`, `SameSite=Strict` cookie, `Secure` over HTTPS. Only a hash of the token is stored.
- After 5 wrong passwords a login waits one minute.
- Changing requests must be JSON and come from the same origin.
- Frames are blocked, and HTTPS is enforced (HSTS) online.
- Changing an employee's password or switching them off ends their sessions.
- An employee can be deleted only if no record names them. Anyone who has worked is switched off instead, so old records keep their name.
- SAP login details live only in server settings, never in a backup or on a screen.
- Online, the setup code stops a stranger from creating the owner account.

## Architecture

| Part | Used |
|---|---|
| Server | Node.js 24+, running TypeScript directly, [Hono](https://hono.dev) |
| Database | SQLite, built into Node (`node:sqlite`), WAL mode |
| Interface | React 19, plain CSS, Lucide icons, Manrope font |
| Build | Vite 8, TypeScript 7 |
| Offline | Service worker for the interface, IndexedDB for data and queued sales |
| Tests | Node's own test runner |

```
server/
  index.ts          starts the server, the SAP worker and serves the interface
  divisions.ts      decides whether Garmin or Primus answers
  app.ts            the API and permission checks
  core.ts           rules for sales, returns, stock, money and customers
  db.ts             tables, transactions, password and token hashing
  reports.ts        every report and the dashboard
  sap.ts            the SAP queue and documents
  sap-practice.ts   the pretend SAP
  demo.ts           sample data
shared/
  pricing.ts        discounts, used by the server and the offline till
  permissions.ts    the list of rights
src/
  main.tsx          sign-in, menu and routing
  pos.tsx           the till
  sales.tsx         all sales, receipts, returns
  products.tsx      catalog
  import.tsx        loading products from a file
  inventory.tsx     stocktaking screen
  warehouse.tsx     warehouse documents and suppliers
  customers.tsx     customers and debts
  marketing.tsx     promotions, loyalty, gift cards
  reports.tsx       dashboard, cash operations, reports
  sap.tsx           the SAP section
  settings.tsx      settings
  account.tsx       my account
  ui.tsx            shared controls
  charts.tsx        charts
  print.tsx         receipts, price tags, printed reports
  xlsx.ts           reading and writing Excel and CSV
  lib.ts            server calls, offline store, formatting
  i18n.ts, words.ts translations
public/             icon, manifest, service worker
test/               tests
docs/               BILLZ comparison and SAP details
```

## Database

One SQLite file. Tables are created at start, and columns added in later versions are added to an existing file.

| Group | Tables |
|---|---|
| Access | `users`, `roles`, `sessions`, `audit` |
| Shops | `shops`, `cashboxes`, `shifts`, `settings`, `counters` |
| Catalog | `products`, `categories`, `brands`, `suppliers`, `prices`, `photos`, `bundle_items` |
| Stock | `stock`, `movements`, `documents`, `document_items` |
| Sales | `orders`, `order_items`, `held`, `held_items` |
| Money | `cash_ops`, `payment_types`, `fin_categories`, `debts` |
| Marketing | `customers`, `customer_notes`, `customer_files`, `notices`, `notice_reads`, `loyalty`, `promos`, `gift_cards`, `gift_uses` |
| SAP | `sap_queue` |

`movements` records every stock change, so stock on any past date can be rebuilt.

## API

Used by the interface. It is not a public API and may change. Bodies and answers are JSON; errors are `{ "error": "..." }`. Everything except `state`, `setup`, `login` and `logout` needs a signed-in session.

| Area | Endpoints |
|---|---|
| Sign in | `GET /api/state` · `POST /api/setup`, `/api/login`, `/api/logout` |
| Account | `GET /api/account` · `POST /api/account/password`, `/api/account/sign-out-others` |
| Start data | `GET /api/boot`, `/api/catalog` · `GET /api/backup` (owner) |
| Products | `GET /api/products/:id` · `POST /api/products`, `/api/products/import`, `/api/products/:id/photos` |
| Photos | `GET /api/photos/:id/:size` · `POST /api/photos/:id/main` · `DELETE /api/photos/:id` |
| Small lists | `POST /api/lists/:list` · `DELETE /api/lists/:list/:id` (`categories`, `brands`, `suppliers`, `fin_categories`, `payment_types`, `cashboxes`) |
| Warehouse | `GET /api/documents`, `/api/documents/:id`, `/api/suppliers` · `POST /api/documents`, `/api/documents/:id/:action` (`send`, `finish`, `cancel`) |
| Till | `POST /api/sales/quote`, `/api/sales` · `GET /api/sales`, `/api/sales/:id` · `GET`, `POST /api/held` · `DELETE /api/held/:id` |
| Shifts and money | `GET /api/shifts`, `/api/money` · `POST /api/shifts/open`, `/api/shifts/close`, `/api/money` |
| Customers | `GET`, `POST /api/customers` · `GET /api/customers/:id` · `POST /api/customers/:id/notes`, `/api/customers/:id/files` · `GET`, `DELETE /api/customer-files/:id` |
| Debts | `GET /api/debts`, `/api/debts/repayments` · `POST /api/debts/repay` |
| Marketing | `GET`, `POST /api/promos` · `POST /api/loyalty` · `GET`, `POST /api/gift-cards` · `GET /api/gift-cards/:code` · `POST /api/gift-cards/sell` |
| Reports | `GET /api/dashboard`, `/api/reports/:name` |
| Settings | `GET`, `POST /api/settings` · `POST /api/shops`, `/api/roles`, `/api/users` · `DELETE /api/users/:id` |
| SAP | `GET /api/sap`, `/api/sap/codes` · `POST /api/sap/codes`, `/config`, `/send`, `/skip`, `/check`, `/pull`, `/numbers`, `/compare` |

## Development

| Command | Does |
|---|---|
| `npm run dev` | Runs with live reload |
| `npm test` | Runs the tests |
| `npm run typecheck` | Checks types |
| `npm run build` | Checks types and builds the interface into `dist/` |
| `npm start` | Runs the built system |
| `npm run demo` | Sample data and a pretend SAP |

Tests cover the business rules (`core.test.ts`), the API and permissions (`api.test.ts`), SAP (`sap.test.ts`) and translations (`words.test.ts`).

Texts are written in English in the code. Russian and Uzbek are in `src/words.ts`, and a test fails if a text on screen has no translation.

## Limits

Not built, because they need an outside account, contract or device:

- Fiscal receipts (OFD / online cash register)
- Charging through Click, Payme, Uzum or card terminals
- SMS campaigns and Telegram bots
- Product marking (Asl Belgisi) and GS1 lookup
- Online shop and marketplace connections, public API

Also not there: editing a finished sale, limiting which devices may sign in, birthday greetings, partner vouchers, selling by amount without a catalogue, prices in other currencies, wholesale prices, native mobile or desktop apps.

A product inside a bundle cannot have serial or batch numbers.

SAP limits: serial and batch numbers are sent but not yet tested against a real SAP, repricing in EMG pos is not sent to SAP, and records made while SAP was off are never sent.

Lists on screen are capped: 1000 receipts in All sales, 500 warehouse documents of each kind.
