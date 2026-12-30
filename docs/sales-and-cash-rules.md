# Sales and cash rules

The rules behind the Sales and cash page. The code and the tests use the same numbers. The fuel stock rules (T6, R5, C1 ...) are in the document "Fuel stock rules for one station".

**Confirmed** means that it was agreed for the station on 30 December 2026. **Guess** means that it was needed to build the page and nobody has been asked yet.

| | Rule | Status |
|---|---|---|
| M1 | A fuel has one price for a whole day. The manager or the owner enters a new price and the day it starts. A price never changes while the pumps are open. | Confirmed |
| | Only the owner can change the price of a closed day. The sales of that day and later days are then worked out again. | Guess |
| M2 | The sales of a shift are its litres from the pump meters, without test litres, times the price of the day. | Confirmed |
| M3 | Each pump has one operator in a shift. One person can run two pumps, and then hands over the money of both together. Customers pay by cash or card. Change money given at the start of a shift is left out of the count. | Confirmed |
| M4 | The operator types in the cash and the card total. The manager counts the money and confirms it, or enters another count. What the operator typed stays on record. The day can't close before this is done for every shift. | Confirmed |
| | When the manager enters the money for an operator, it is counted at the same time. A shift that sold nothing needs no money. | Guess |
| M5 | The difference is cash plus card, minus the sales. Below zero is short, above zero is over. | Confirmed |
| | Fuel on credit counts next to the cash and the card total (K3). | Guess |
| M6 | A shift that nobody read is checked together with the next shift of the same pump, because the next readings hold the litres of both. | Guess |
| M7 | When the money is out by more than Rs 100, the manager writes down why and the owner sees a warning. The owner can change the Rs 100 on the Limits page. | Confirmed |
| M8 | Fuel sold after the last reading of a shift counts in the sales of the day, but belongs to no operator. | Guess |
| M9 | The manager corrects a counting mistake until the day is closed. After that the owner has to approve it. | Guess |
| M10 | The manager and the owner see the sales and the differences. The operator sees only what they handed over. | Confirmed |
| | What an operator was short comes off their salary (W15). | Confirmed on 30 December 2026. Until then the rule was that nothing is taken from salaries. Which shortages count is still open, so it is switched off. |

Fuel on credit has its own rules, K1 to K12, in [`credit-rules.md`](credit-rules.md). Shifts, attendance and salaries have theirs, W1 to W15, in [`staff-rules.md`](staff-rules.md).
