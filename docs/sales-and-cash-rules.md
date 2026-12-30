# Sales and cash rules

The rules behind the Sales and cash page. The code and the tests use the same numbers. The fuel stock rules (T6, R5, C1 ...) are in the document "Fuel stock rules for one station".

**Confirmed** means that it was agreed for the station, or answered by its owner, on 30 December 2026. **Guess** means that it was needed to build the page and nobody has been asked yet.

| | Rule | Status |
|---|---|---|
| M1 | A fuel has one price for a whole day. The manager or the owner enters a new price and the day it starts. A price never changes while the pumps are open. | Confirmed |
| | Only the owner can change the price of a closed day. The sales of that day and later days are then worked out again. | Guess |
| M2 | The sales of a shift are its litres from the pump meters, without test litres, times the price of the day. | Confirmed |
| M3 | Each pump has one operator in a shift. One person can run two pumps, and then hands over the money of both together. Customers pay by cash or card. Change money given at the start of a shift is left out of the count. | Confirmed |
| M4 | The operator types in the cash and the card total. The manager counts the money and confirms it, or enters another count. What the operator typed stays on record. The day can't close before this is done for every shift. | Confirmed |
| | When the manager enters the money for an operator, it is counted at the same time. A shift that sold nothing needs no money. | Guess |
| M5 | The difference is cash plus card, minus the sales. Below zero is short, above zero is over. | Confirmed |
| | Fuel on credit counts next to the cash and the card total (K3). | Confirmed |
| M6 | A shift that nobody read is checked together with the next shift of the same pump, because the next readings hold the litres of both. | Guess |
| M7 | When the money is out by more than Rs 100, the manager writes down why. The owner can change the Rs 100 on the Limits page. | Confirmed |
| | The owner sees every shift that was short, and ticks it off. | Confirmed |
| | Less than one rupee is rounding and does not count as short. Money that is over shows to the owner only above the Rs 100. | Guess |
| M8 | Fuel sold after the last reading of a shift counts in the sales of the day, but belongs to no operator. | Guess |
| M9 | The manager corrects a counting mistake, also after the day is closed. Then the owner sees it, and ticks it off. | Confirmed |
| M10 | The manager and the owner see the sales and the differences. The operator sees only what they handed over. | Confirmed |
| | What an operator was short comes off their salary (W15). | Confirmed on 30 December 2026. Until then the rule was that nothing is taken from salaries. Which shortages count is still open, so it is switched off. |
| | The manager and the owner can see what each operator was short in each month. One check with the money of two operators belongs to neither of them. | Confirmed |

Fuel on credit has its own rules, K1 to K16, in [`credit-rules.md`](credit-rules.md). Shifts, attendance and salaries have theirs, W1 to W15, in [`staff-rules.md`](staff-rules.md).
