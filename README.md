# MG

A private shop system: till, stock, customers, promotions, money and reports, for several shops. It works in a browser on a computer or phone, can be installed as an app, and the till keeps selling without a connection. Languages: Uzbek, Russian, English.

It copies what BILLZ does, not its code, texts or images. [docs/billz-comparison.md](docs/billz-comparison.md) lists what matches, what differs and what is missing.

## Run

Needs Node.js 24 or newer.

```
npm install
npm run build
npm start
```

Open http://localhost:4173 and create the owner account.

To look around with sample data, run `npm run demo` instead. It uses a separate file and recreates it every time. The password for every demo login is `demo-demo`:

| Login | Role | Shops |
|---|---|---|
| `demo` | Owner: everything | All |
| `manager` | Manager: everything except Settings | All |
| `aziza` | Cashier | Chilonzor |
| `bekzod` | Cashier | Yunusobod |
| `dilnoza` | Cashier | All |
| `sklad` | Storekeeper: products and warehouse | All |

## Phones and other tills

By default only this computer can connect. To open it to the shop network:

```
$env:HOST='0.0.0.0'; npm start
```

Then open `http://<this computer's address>:4173` on the other devices. Over plain `http`, browsers do not allow installing the app, the camera scanner, or opening the till without a connection on those devices, and passwords travel unencrypted. For real use put it behind HTTPS.

## Online, on Render

`render.yaml` describes everything: one web server in Frankfurt with a 5 GB disk. It needs a paid plan (in December 2026: $7 a month, plus $0.25 per GB of disk). **The free plan cannot be used: it has no disk, so every restart would delete the data.**

1. Push this folder to a private GitHub repository.
2. In Render: New → Blueprint, choose the repository, Apply.
3. When it is live, open the service → Environment and copy `SETUP_CODE`.
4. Open the `onrender.com` address, enter the code and create the owner account. Add employees in Settings.

Every later push to the main branch updates the site. It is unavailable for a few seconds each time. Keep one server only: the data is a file on its disk.

## SAP Business One

MG can send every sale, return, repayment, stock document and money operation to SAP, and load products and prices from it. How each record is booked: [docs/sap.md](docs/sap.md).

It is off until the server has these settings (on Render: Environment) and an owner switches it on in the SAP section:

| Setting | Example |
|---|---|
| `SAP_URL` | `https://sap.example.com:50000` (Service Layer) |
| `SAP_COMPANY` | the company database; **use a test company first** |
| `SAP_USER`, `SAP_PASSWORD` | a separate SAP user for MG, not a person's |

`npm run demo` uses a pretend SAP, so everything can be tried safely.

## Your data

On Render the data is on the disk at `/var/data/shop.db`. Render keeps a daily snapshot for 7 days. An owner can also download a full copy in Settings → Company; do this weekly and keep it elsewhere.

On your own computer everything is in `data/shop.db`, and **there is no automatic backup.** Use the same button, or stop the server before copying the file (or copy `shop.db`, `shop.db-wal` and `shop.db-shm` together).

## Work on it

`npm run dev` runs with live reload, `npm test` runs the tests, `npm run typecheck` checks types.

- `server/core.ts` — the rules for sales, returns, stock and money
- `server/reports.ts` — every report
- `server/sap.ts` — the SAP queue and documents; `server/sap-practice.ts` is the pretend SAP
- `server/app.ts` — the API and permission checks
- `shared/pricing.ts` — discounts, used by both the server and the offline till
- `src/` — the screens; `src/words.ts` holds the translations
