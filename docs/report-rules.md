# Rules for the reports and the daily message

The rules behind the Reports page. The code and the tests use the same numbers. The reports only add up what the other parts keep: fuel stock (T6, R5, C1 ...), sales and cash ([M1 to M10](sales-and-cash-rules.md)), credit ([K1 to K16](credit-rules.md)), staff ([W1 to W15](staff-rules.md)), and expenses and banks ([E1 to E14](expenses-and-bank-rules.md)).

**Owner** means that the station's owner decided it, on 30 December 2026. **Agreed** means that it was settled in this project after the owner's answers. **Guess** is a detail that nobody has been asked about, or has answered.

## The reports

| | Rule | Status |
|---|---|---|
| B1 | The daily report shows one closed day: litres and sales of each fuel, cash, card and credit, money short or over, expenses, and the fuel left in each tank. The manager and the owner see it, on the screen and as a PDF. It holds no cost of fuel and no profit. | Owner |
| | It shows the day as its records stand now, so later corrections are in it. | Guess |
| B2 | The report of a month, or of any days up to a year, shows sales, loads, profit, what credit customers owe, and the forecast. Only the owner sees it. A period longer than 2 months is shown month by month. | Owner: the profit is for the owner only, and the period can be chosen. That the manager sees nothing of this report is a guess. |
| B3 | Sales are split by fuel, in litres and rupees. | Owner |
| B4 | Sales are also counted in loads. 1 load is one order of the fuel, 6,600 L, and is shown with one decimal. | Owner |
| B5 | Sales are split by the way of paying: cash, card, and credit customers. Someone who paid the manager later the same day (K13) has a line of their own. | Owner |
| | Cash and card can't be split by fuel. An operator hands over the money of both fuels together. Credit can, because each slip names its fuel. | |
| B9 | The report lists what each credit customer owed at the end of the period, by the bills, slips and payments up to that day. | Owner |
| B10 | The forecast of the running month is what is sold so far, plus a usual day for each day that is left. A usual day is the average of the last 7 closed days, the same number of days as in the stock rules. Each day counts at the price that is entered for it. The month before stands next to it, in loads. | Owner: from the daily sales, in rupees and in loads. The last 7 days are a guess. |

## The profit

| | Rule | Status |
|---|---|---|
| B6 | The cost of fuel is what the invoice says after the discount, with VAT. The discount is the station's commission, and it changes. The cost of a litre is entered with each delivery. | Owner |
| | The oldest fuel in a tank counts as sold first. | Guess |
| | The owner enters what the fuel in the tanks had cost on the first evening. Without it, that fuel counts at the cost of the first delivery, and the report says so. | Guess |
| | Stock is an estimate. When more is sold than a tank should hold, it counts at the last cost, and comes off the next delivery. | Guess |
| | Fuel that a stock adjustment took out is a cost. Lost fuel is not, because losses are not measured yet. | Guess |
| B7 | Salaries are a cost with the station's share of EPF and ETF, in the month they were earned, not when they are paid. Advances change nothing. | Guess |
| | A period that is not a whole month gets its share of the days. Until the salaries of a month are sent, they are worked out from the attendance so far. | Guess |
| | Money that is short at the pumps is a cost. What comes off the operator's salary for it (W15) is added again. So is a difference at a cash count (E8). | Guess |
| B8 | Every type of expense counts as a cost on the day it is paid, until the owner marks the type as "not a cost". Such types are shown below the profit, with what is left after them. | Guess. This is for payments such as income tax, or things bought to keep for years. |
| | What the banks keep from the card money (E10) is a cost. | Guess |
| | Loans, money the owner takes or puts in, and payments for fuel are not in the profit. Fuel counts when it is sold (B6). | Guess |
| | VAT that is paid to the tax office is a cost when it is entered as an expense, because the sales and the cost of the fuel both have VAT in them. | Guess. The accountant should check it. |
| | EPF and ETF are in the salaries already. A type of expense for paying them has to be marked as "not a cost". | |

## The daily message to the supplier

| | Rule | Status |
|---|---|---|
| B11 | The message has the station's own layout: the dealer number and name, the sales and the stock of the last closed day in whole litres, and the order form. The stock is the estimate from meters and deliveries. | Agreed |
| | The dealer number, the name and the area manager's phone number are typed in on the Setup page. They are not kept in this repository. The supplier's name for each fuel, such as LP92, is on the Setup page too. | |
| B12 | The system writes the message, and suggests an order when a tank is low by the stock rules. The manager checks the order, the bowser and the delivery date. One tap opens WhatsApp with the text ready, and the manager sends it. | Agreed |
| | An order that an earlier message asked for is not suggested again until fuel of that kind has come. | Guess |
| | The system can't see whether the message was sent in WhatsApp. It keeps the text, who opened it and when. A message that was not sent can be taken back, and stays on record. | |
| B13 | The message has to go out before 9:30 every morning. A reminder shows on every page for the manager and the owner from 9:00 on, until it has gone out. When the day is not closed yet, it says that first. The owner can change the time on the Limits page. | Owner: before 9:30. Agreed: the reminder. |
| | The reminder shows only while the system is open on a phone or a computer. It starts once the dealer number is entered. | |

An operator sees none of this (M10, E14).
