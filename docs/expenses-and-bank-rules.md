# Rules for expenses, cash, banks and loans

The rules behind the Expenses page, the Cash and bank page and the loans. The code and the tests use the same numbers. The rules for money (M1 to M10) are in [`sales-and-cash-rules.md`](sales-and-cash-rules.md), those for credit (K1 to K16) in [`credit-rules.md`](credit-rules.md), those for staff (W1 to W15) in [`staff-rules.md`](staff-rules.md), and the fuel stock rules (T6, R5, C1 ...) in the document "Fuel stock rules for one station".

**Owner** means that the station's owner decided it, on 30 December 2026. **Law** means that it comes from a tax rule, which was read on the same day. **Guess** is a detail that nobody has been asked about, or has answered.

## Expenses

| | Rule | Status |
|---|---|---|
| E1 | Every expense has a type. A new station starts with a short list of common ones. The manager and the owner add types, rename them and switch them off. A type is never deleted, because old expenses use it. | Owner: the list is the station's own. It is typed in on the page and is not kept in this repository. |
| | The owner can set a limit in rupees for a type, for each expense or for all of one day together. | Owner: some types have a highest amount, such as for a day or for each bowser. |
| E2 | The manager or the owner enters an expense: type, amount, the day it was paid, and how. Who was paid, the bill number and a note can be added. It works with or without a bill. Nothing has to be approved. | Owner |
| E3 | The owner sees every day on which the expenses together are above Rs 5,000, or a type is above its limit. The day stays on the Overview until the owner ticks it off. An expense that is entered later for the same day brings it back. | Owner. The owner can change the Rs 5,000 on the Limits page. |
| | One expense above Rs 5,000 needs a bill number, the name of who was paid, or a note. | Guess |
| E4 | An expense is paid in cash, by cheque, by card or by bank transfer. Cash comes out of the station's cash in hand. | Owner |
| | From Rs 500,000 on, the tax office does not accept a cost that was paid in cash. This counts what one person gets in a day, and what is paid for one bill. The manager can't enter such an expense as cash. The owner can, because the money may already be gone, and is told what it means. | Law ([an article](https://www.ft.lk/columns/Rs-500-000-payment-rule-When-cash-can-cost-you-more-in-tax/4-800991), [a notice](https://assets.kpmg.com/content/dam/kpmgsites/lk/pdf/kpmg-tax-news/2026/june/Notice_on_IRA_Amendments.pdf)). The accountant should check it. |
| | The system adds up expenses with the same name or bill number. It can't see that two names are the same person. | |
| E5 | Refreshment money is worked out from who was at work (W6), and given in cash on the day. The manager ticks the days on which it was given, and each day becomes one expense. When the attendance changes later, the day comes back with the new amount. | Owner. Ticking the days is a guess. |
| E6 | A wrong entry on any of these pages is taken out with a reason, and entered again. The manager can do that on the day it was entered, and the owner also later. It stays on record. | Guess, the same as W12 |

## Cash in hand

| | Rule | Status |
|---|---|---|
| E7 | Cash in hand is worked out day by day. What comes in: the cash of the shifts, as the manager counted it (M4), what customers paid the manager in cash, borrowed cash, cash taken from the bank, and cash the owner put in. What goes out: expenses, salaries and advances in cash, loans paid back in cash, cash given to the owner, and cash taken to the bank. | Guess |
| | An operator hands over everything and pays no expenses out of a shift's money. Change money for the pumps is left out, as in M3. | Guess |
| E8 | The manager counts the cash at the end of a closed day. The first count is what the system starts with. After that, each count is compared with what should be there, and the next day starts from the count. | Guess |
| | A count that is out by more than Rs 100 (the limit of M7) needs a note. The owner sees every count of the manager that is out by Rs 1 or more. The difference is worked out again when something is entered later for a day before the count. | Guess |
| E9 | Cash goes to the bank on the same day or the next one, at a cash deposit machine or at the counter. | Owner |
| | A deposit needs the number on its slip or receipt. A warning shows when more than Rs 5,000 is older than that. The oldest cash counts as banked first. The owner can change the day and the Rs 5,000 on the Limits page. | Guess |

## Banks, card money and fuel

| | Rule | Status |
|---|---|---|
| E10 | Card money is on its way from the day the shift was counted until the manager enters that it reached the bank. It takes up to 3 days. Weekends and holidays don't count. After that it shows as late. | Owner |
| | The oldest card money counts as received first. More than what is on its way can't be entered. What the bank kept as its charge is entered with it, and counts as a cost of the month. | Guess. The charge is not known yet. |
| E11 | The station keeps a list of its banks by name. Some are used only for the card machines. Account numbers are refused. | Owner |
| E12 | Fuel is paid by bank transfer before it comes, without credit. The payments are entered, and compared with the fuel that came since the first one, by its litres and its cost per litre. The rest is what is paid ahead. | Owner. The comparison is a guess. It can be a few rupees off the invoices. |

## Loans

| | Rule | Status |
|---|---|---|
| E13 | Money that people lend to the business is kept by person, as "Loan Payable – [name]". In the books that belongs to the current liabilities, under short-term borrowings. | Owner |
| | Each entry is money that was borrowed or paid back. A day to pay it back by is optional, and shows as late when it is over. What is paid back comes off the oldest loan first. What was owed before the system is typed in once, and only the owner changes it later. | Guess |
| | There is no interest. If some is paid, enter it as an expense. | Guess |

## Who sees it

| | Rule | Status |
|---|---|---|
| E14 | The manager and the owner see all of this. An operator sees none of it. | Guess. The owner may want to keep the loans to themselves. |

## What the system does not do

- It does not know the balance of a bank account, and it does not read bank statements.
- It does not follow cheques that customers paid with until the bank has cleared them.
- It does not keep photos of bills.
- It does not record that EPF and ETF were paid. Nobody has them now (W7).
- It does not tell business costs and private ones apart. That matters for the profit, which comes with the reports.
