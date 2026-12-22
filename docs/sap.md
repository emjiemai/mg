# EMG pos and SAP Business One

**Status: tested only against a pretend SAP written for this project, never against a real one.** SAP's public pages confirmed the sign-in, but not every field name. Before real use, run "Check the connection" and then the checklist below in a SAP test company, with your accountant.

## How it works

A sale and its place in the queue are saved together, so nothing is lost if SAP is away. A background job sends the queue every few seconds. If SAP does not answer, it tries again after 15 seconds, then 1, 5, 15 and 60 minutes. If SAP refuses a record, that record waits in the SAP section with the reason, and the others go on.

Every document carries a unique number (`MG-…`). If an answer is lost, EMG pos looks for that number in SAP before sending again, so nothing is booked twice.

## What is booked

| In EMG pos | In SAP |
|---|---|
| Sale | A/R invoice, and one incoming payment for each payment type |
| Return | A/R credit note, and an outgoing payment for the money given back |
| Exchange | Invoice and credit note; the swapped part goes through the clearing account |
| Cashback or gift card spent | Incoming payment to its own account |
| Sale on credit | Invoice left open, on the customer's own card. EMG pos creates the card (name and phone) |
| Debt repayment | Incoming payment for that invoice |
| Import or order with a supplier | Goods receipt PO |
| Import without a supplier, surplus in stocktaking | Goods receipt |
| Return to supplier | Goods return |
| Transfer | Inventory transfer, when it is received, with the received quantity |
| Write-off, shortage in stocktaking | Goods issue |
| Payment to a supplier | Outgoing payment on account |
| Income, expense, cash collection, gift card sold, move between tills, shift difference | Journal entry |

Other sales go to one walk-in customer. Customers' names go to SAP only when they buy on credit.

## Who owns what

SAP owns product names, prices and the official books. EMG pos owns sales. "Load products" replaces names and prices in EMG pos. Repricing done in EMG pos is **not** sent to SAP.

## Good to know

- Prices and supply prices in EMG pos are treated as including VAT.
- A return on a credit sale leaves an open credit note next to the open invoice. The customer's balance is right; reconcile the two in SAP.
- Records made before switching on, or while it is off, are never sent. Enter opening stock and debts in SAP yourself.
- Items with serial or batch numbers are not supported.
- If a saved invoice has a different total in SAP, the record stops and shows both sums. Correct that invoice in SAP, then mark the record as entered by hand.
- Loading products and comparing stock are done by button, not on a schedule.

## Checklist in the test company

1. Codes and accounts filled in; "Check the connection" is green.
2. One sale of each kind: cash, card, mixed, credit, with a gift card, with cashback.
3. A return, an exchange and a repayment.
4. An import, a transfer, a write-off and a stocktaking.
5. The accountant checks VAT, the accounts and that the clearing account is zero.
6. Disconnect SAP, sell something, connect it again: the sale arrives once.
