# Staff rules

The rules behind the Staff page, the salaries and the page "My work". The code and the tests use the same numbers. The rules for money (M1 to M10) are in [`sales-and-cash-rules.md`](sales-and-cash-rules.md), those for credit (K1 to K16) in [`credit-rules.md`](credit-rules.md), those for expenses and banks (E1 to E14) in [`expenses-and-bank-rules.md`](expenses-and-bank-rules.md), and the fuel stock rules (T6, R5, C1 ...) in the document "Fuel stock rules for one station".

**Owner** means that the station's owner decided it, on 30 December 2026. **Law** means that the figure comes from an official page, which was read on the same day. **Guess** is a detail that nobody has been asked about, or has answered.

| | Rule | Status |
|---|---|---|
| W1 | The manager or the owner keeps the staff list. It has everyone who works at the station, also people who do not sign in. A person who signs in is connected to their account. Someone who leaves gets a last working day and stays on record. The jobs now are pumper, manager, owner, director and accountant. | Owner |
| W2 | Only the owner sets what a person earns, from the start of a month: pay by the month, by the day or by the shift, a monthly allowance, refreshment money for each day, the rupees for an hour of overtime, EPF and ETF or not, and the days of paid leave in a year. | Owner. There is no overtime and no paid leave now, so those stay empty. |
| W3 | The manager plans the shifts one week at a time, and can fill a week from the week before. A plan that stays the same can be used for up to 12 more weeks. That fills empty shifts only, so a change that was already made stays. Each shift of a pump has one person. People who do not work at the pumps are planned by the day. The owner sees the plan. When an operator has not read the meters of a shift, the planned person is offered as the one who hands over its money. | Owner |
| W4 | The manager marks each planned person for each shift: at work, absent without pay, or off because they swapped with someone. Paid leave can be chosen when the owner has given days for it, and overtime can be entered when the owner has set a rate. Someone who was not in the plan can be added. They either cover for a person who is absent, which is paid extra, or have swapped, which changes nobody's pay. This can change until the salaries of the month are sent. It does not hold up closing the day. | Owner |
| W5 | Shifts at the same time, such as Pumps 2 and 3 in the peak hours, count as one shift. A person who misses one of two shifts on a day misses half a day. Covering a shift counts as one day, and covering a shift under 6 hours, such as one peak of Pumps 2 and 3, as half a day. | Guess |
| W6 | For pay by the month, a day without pay takes off one thirtieth of the pay and the allowance, and covering for someone for a day adds as much. The owner can change the 30 on the Limits page. Someone who starts or leaves during a month gets the part for the days they were employed. Pay by the day or by the shift counts what was worked, and paid leave. | Owner |
| | Refreshment money, Rs 300 a day for a pumper, counts for each day the person came. It is given in cash on the day as an expense (E5), and the salary slip only shows it. | Owner |
| W7 | EPF is 8% from the salary and 12% from the station. ETF is 3% from the station. | Law ([EPF](https://epf.lk/?p=811), [ETF](https://etfb.lk/employers-faq)) |
| | They are worked out from the pay, the allowance, covered shifts and refreshment money, also when that is given in cash. Overtime and extra lines are left out. | Law ([what counts for EPF](https://epf.lk/?p=171)). An extra line that is a regular allowance would count too, so enter that as the allowance. |
| | The owner chooses for each person whether EPF and ETF are paid. | Owner: nobody now, because all are temporary. The EPF Department says that [temporary, casual and shift workers have to be enrolled too](https://epf.lk/?p=203). |
| W8 | The manager can add an extra line to a salary, such as a bonus for Ramadan or Eid, or income tax, with what it is for. | Owner |
| W9 | The manager can give a salary advance alone. From the 1st to the 20th of a month, one person can take up to Rs 20,000. After that, they can take what is left of their salary of the month. Anything above waits for the owner, and so does an advance that has to come off a later salary. An advance comes off the next salary, and what does not fit comes off the one after it. | Owner |
| W10 | The manager sends the salaries of a month to the owner once the month is over, every planned shift is marked, everyone's pay is set and no advance is waiting. The months go in order. The owner approves the salaries before they are paid. | Owner |
| W11 | Salaries that are sent do not change, and neither does the attendance of that month. The manager can take them back while they wait. The owner can send them back until the first one is paid. After that, a mistake is put right in the next month with an extra line. | Guess |
| W12 | After the money is given, the manager marks who was paid, how and when. A wrong entry can be taken out by the manager on the same day, and by the owner later. | Guess. There is no fixed pay day in the system, because nobody has named one. |
| W13 | A person sees their own shifts, attendance and salaries, and nobody else's. A salary shows once the owner has approved it. The manager and the owner see everyone's. | Owner |
| W14 | Paid leave can't go over the days that the owner has set for the year. | Guess. Nobody has paid leave now. |
| W15 | When an operator was short by more than Rs 100 in a shift, all of it comes off their salary of that month, before an advance. A smaller shortage is ignored, and money that was over in another shift does not make up for a shortage. The Rs 100 is the limit of M7, and each month keeps the limit it was sent with. The owner sees the amount before approving the salaries, and can switch this off on the Limits page. | Owner |
| | A shift that two operators can only be checked for together counts for neither. All days of the month have to be closed first. When a credit slip or a correction later makes a shortage smaller, the next salary gives the difference back. What does not fit in one salary comes off the next. | Guess |

## What the system does not check

These are left to the owner:

- The [minimum wage](https://labourdept.gov.lk) of Rs 30,000 a month and Rs 1,200 a day, from 1 January 2026.
- The rate for overtime, which has to be at least 1.5 times the normal pay of an hour.
- The days of leave the law gives. For shops and offices that is [14 annual and 7 casual days](https://labourdept.gov.lk/?p=5785), with fewer in the first year. Whether a fuel station falls under the same law was not checked.
- How much may be taken off one salary. The law for shops and offices, section 19, allows it only when the person agrees, and at most 60% at one time. That was read in an unofficial copy, and whether it covers a fuel station was not checked. The system takes off money short and advances until nothing is left.
- Income tax (APIT). It can be entered as an extra line.

EPF and ETF are to be paid by the last working day of the next month. The system shows the amounts. It does not make the forms, and it does not record that they were paid.
