# Credit customer rules

The rules behind the Credit customers page and the credit slips at the pump. The code and the tests use the same numbers. The rules for money (M1 to M10) are in [`sales-and-cash-rules.md`](sales-and-cash-rules.md), and the fuel stock rules (T6, R5, C1 ...) in the document "Fuel stock rules for one station".

**Confirmed** means that the station's owner, or the owner of this repository, agreed to it on 30 December 2026. **Guess** means that it was needed to build the page and nobody has agreed to it yet.

| | Rule | Status |
|---|---|---|
| K1 | Only customers on the list get fuel on credit. The manager or the owner adds them. Only the owner sets the credit limit, which is the most a customer may owe. The owner sees a new customer until the limit is set. | Confirmed |
| K2 | For fuel on credit, the operator enters what the station's paper slip holds: its number, the customer, the vehicle number, the pump and the fuel, the litres or the rupees, and the receiver's name, which is mostly the driver. A number belongs to one slip in the whole station. The price is the normal price of that day. | Confirmed |
| | A vehicle can have no number plate yet. The operator ticks that instead of entering a number. | Confirmed |
| | A paper slip has a line for each fuel. A slip with petrol and diesel is entered once for each of them, with the same number, customer and day. Its lines for gas and other products are left out, because the owner keeps gas apart from the filling station. | Guess |
| | When the slip says rupees, exactly those rupees are owed, and the litres are worked out. When it says both, they have to match. | Guess |
| K3 | Credit counts next to the cash and the card total. The difference of a shift is cash plus card plus credit, minus the sales. The manager compares the slips with the paper ones when counting the money. | Confirmed |
| K4 | A slip that was forgotten until its day was closed is entered by the manager and counts at once. The owner sees it, and ticks it off. | Confirmed |
| | The manager also corrects the litres of a slip, or takes one out, after the close. An operator can take out their own slip until the money of the shift is handed over. | Guess |
| K5 | When a customer has no limit yet, or has nothing left of it, the operator sees "Ask the manager first". A slip is saved all the same, because the fuel is already gone. The manager and the owner see who is over the limit. | Confirmed |
| K6 | Each customer has their own number of days to pay, mostly 7, 15 or 30. | Confirmed |
| | A customer with fewer than 28 days gets a bill when that many days have passed since the first fuel that is not on a bill. The others get one when the month is over. | Confirmed |
| | A bill is late when it is not paid the same number of days after it was made. | Guess |
| | The manager can also make a bill at any time with the slips they tick, even for one slip. | Guess |
| K7 | A bill never changes. While a slip is on a bill, neither the slip nor its price can change. A wrong bill is taken out, and a new one is made. | Guess |
| K8 | Customers pay the manager, by cash, cheque, card or bank transfer. This money is not part of the money of a shift. They can pay in parts. A payment is for one bill, for one slip or for the whole account. | Confirmed |
| | Money for the whole account pays off the oldest amount first. What is paid beyond that counts for the next bill. | Confirmed |
| K9 | A late bill shows a warning to the manager and the owner. There is no extra charge. When a cheque comes back, its payment is taken out and the customer owes the money again. | Confirmed |
| | The manager can take out a payment on the day it was entered. After that only the owner can. | Guess |
| K10 | What a customer owed before the system is entered with the customer, as the old balance. It is paid off first. | Confirmed |
| | After that only the owner can change it. | Guess |
| K11 | An operator sees the names of the customers, whether to ask first, and their own slips. They never see what a customer owes. They do see what someone still has to pay the same day (K13). | Guess |
| K12 | A bill has the same layout as a tax invoice (K15), with the pump prices and without VAT lines, and lists its slips below. It is not a tax invoice. | Confirmed |
| K13 | People who pay later the same day, such as the drivers of three-wheelers, bikes, buses and vans, are not customers and don't get into the accounts. | Confirmed |
| | They pay an operator or the manager. Someone who has not paid when the day closes is put on the account of a credit customer by the manager. | Confirmed |
| | The operator enters their name, the vehicle and the fuel, without a slip number. The fuel counts as credit in its shift. When they pay an operator, it is part of the money of that operator's shift. When they pay the manager, it is not. They pay the whole amount. | Guess |
| | A day can't be closed while someone still has to pay and is not on an account. | Guess |
| K14 | Credit customers pay the normal price. The owner plans a discount for large diesel customers later. | Confirmed |
| K15 | The station is registered for VAT. A customer gets a tax invoice when they ask for one, for one slip or for a whole bill. | Confirmed |
| | The pump price already holds the 18% VAT. The VAT is taken out of the total of the bill, as on the station's own tax invoices. There is one line for each fuel and price. | Confirmed |
| | The numbers go on from the last one the station used before the system. | Guess |
| | A tax invoice is made from a bill. Its date is the last day of the bill, unless the manager chooses a later one. It keeps the names and numbers it was made with. Only the owner can cancel one, and its number is not used again. The owner can change the 18% on the Limits page. | Guess |
| K16 | The manager and the owner can print the account of a customer for any period: what was owed before it, every slip and payment, and what is owed at the end. | Confirmed |

The form of a tax invoice follows the tax office: the words "TAX INVOICE", the name, address and tax number (TIN) of both sides, a number such as `26DEC_MBI_0012`, the date of the invoice and of the supply as MM/DD/YYYY, the quantity, and the amounts without VAT, the VAT and the total in rupees with 2 decimals, and the total in words. The order is that of the station's own tax invoices. Sources, read on 30 December 2026: [circular SEC/2026/E/03](https://www.ird.gov.lk/en/publications/Circulars_Circulars/SEC_2026_E_03_E.pdf) and [the change of its first day to 1 October 2026](https://www.lookuptax.com/tax-changes/sri-lanka/vat-invoice-format-postponed-2026). The station's accountant still has to check it.
