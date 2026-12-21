# Compared with BILLZ

Sources: the public pages of billz.io (features, prices) and docs.billz.io (data model, processes, sale lifecycle, glossary, API reference), read in December 2026. Screens were compared with the published pictures of the BILLZ phone app (App Store) and the billz.io/lite page. **The BILLZ desktop web app was not seen from the inside: it needs an account.** Desktop layouts and details that the public pages do not describe are my own decisions, so this is not an exact copy.

## Screens matched to the published pictures

- White and blue look, rounded cards, filled inputs, blue prices. The name and logo are our own.
- Phone bottom bar: dashboard, products, till, sales, menu
- Products: count buttons, photos (up to 10, one main), SKU and barcode under the name
- Payment: one-tap payment types, "Mixed payment" switch, amount left to pay, Hold and Pay
- Sales: all shops together or one, grouped by day, with units, customer and shop
- Debts: Debts and Repayments, overdue / unpaid / paid counts, one payment for several debts
- Dashboard and shop summary: chart with one line per shop, also as bars or shares, or as a table

## Built

| Area | What works |
|---|---|
| Till | Search, barcode scanner, camera scan where the browser supports it, manual discounts, promo codes, held receipts, split payment, change, credit, cashback, gift cards, receipt printing, selling offline |
| Returns | Full, partial and exchange, from the original receipt |
| Shifts | Opening cash, closing count, difference |
| Products | Products, services, bundles, variations, price per shop, low-stock warning, Excel/CSV import and export, price tags with barcodes |
| Warehouse | Imports, purchase orders, returns to suppliers, transfers, write-offs, stocktaking, repricing, supplier balances |
| Customers | Profile, history, tags, notes, debts and repayments |
| Marketing | 7 promotion types, promo codes, discount and cashback programmes with levels, gift cards |
| Money | Income, expenses, supplier payments, cash collection, moves between tills |
| Reports | Dashboard and 22 reports, including ABC, RFM, stock on a date, profit and loss; all export to Excel |
| My account | Every employee can change their own password and sign out other devices |
| SAP | Sends sales, stock and money to SAP Business One and loads products and prices ([details](sap.md)); not yet tried with a real SAP |
| Settings | Shops, tills, employees, roles with separate rights, payment types, activity log |

## My decisions — check that they suit you

- An item gets either one promotion or the loyalty discount, whichever is better for the customer. They never add up.
- The cost of goods is the weighted average of supply prices.
- A return first takes back the cashback part, then reduces the customer's debt, and only then gives money.
- If a transfer arrives short, the missing goods go back to the sending shop's stock. Write them off there if they are lost.
- A held receipt reserves its goods until it is finished or deleted.
- A gift card counts as revenue when it is spent, not when it is sold.
- An offline sale is always accepted later, with the money actually taken, even if stock goes below zero.
- Money is in whole so‘m only.

## Not built

These need an outside account, contract or device:

- Fiscal receipts (OFD / online cash register). **Receipts printed here are not fiscal receipts.**
- Click, Payme, Uzum and card terminals. They exist as payment types, so the cashier records the payment, but nothing is charged.
- SMS campaigns and Telegram bots
- Product marking (Asl Belgisi) and GS1 lookup
- Online shop and marketplace connections, public API

These could be added without anyone else: editing a finished sale, limiting which devices may sign in, automatic birthday greetings, vouchers for partner shops, selling by amount without a catalogue, repricing by currency rate, prices in dollars, wholesale prices, a public marketing website, and native desktop and mobile apps (today it is one installable web app).
