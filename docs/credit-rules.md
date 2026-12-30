# Credit customer rules

The rules behind the Credit customers page and the credit slips at the pump. The code and the tests use the same numbers. The rules for money (M1 to M10) are in [`sales-and-cash-rules.md`](sales-and-cash-rules.md), and the fuel stock rules (T6, R5, C1 ...) in the document "Fuel stock rules for one station".

Every rule here is a **guess** so far. The station has been asked about them, and has not answered yet.

| | Rule |
|---|---|
| K1 | Only customers on the list get fuel on credit. The manager or the owner adds them. Only the owner sets the credit limit, which is the most a customer may owe. |
| K2 | For fuel on credit, the operator enters the customer, the vehicle number, the pump and the fuel, the litres and the slip number. The price is the normal price of that day. A slip number counts once for each customer. |
| K3 | Credit counts next to the cash and the card total. The difference of a shift is cash plus card plus credit, minus the sales. The manager compares the slips with the paper ones when counting the money. |
| K4 | An operator can take out their own slip until the money of the shift is handed over. After that the manager corrects slips until the day is closed. After the close, the owner approves a correction, and also a slip that was forgotten. |
| K5 | When a customer has no limit yet, or has nothing left of it, the operator sees "Ask the manager first". A slip is saved all the same, because the fuel is already gone. The manager and the owner see who is over the limit. |
| K6 | The manager makes the bills once a month. A bill holds every slip of the closed days up to a date that is not on a bill yet, so a late slip goes on the next one. It is to be paid 14 days after it was made. The owner can change the 14 days on the Limits page. |
| K7 | A bill never changes. While a slip is on a bill, neither the slip nor its price can change. A wrong bill is taken out, and a new one is made. |
| K8 | Customers pay the manager, by cash, cheque, card or bank transfer. This money is not part of the money of a shift. They can pay in parts, and a payment pays off the oldest amount first. What is paid beyond that counts for the next bill. |
| K9 | The manager can take out a payment on the day it was entered. After that only the owner can, for example when a cheque comes back. |
| K10 | What a customer owed before the system is entered with the customer, as the old balance. It is paid off first. After that only the owner can change it. |
| K11 | An operator sees the names of the customers, whether to ask first, and their own slips. They never see what a customer owes. |
| K12 | A bill has no VAT lines. It is not a tax invoice. |
