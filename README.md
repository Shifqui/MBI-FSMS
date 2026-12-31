# MBI-FSMS

MBI Fuel Station Management System. It keeps six things for one station:

- **Fuel stock:** what comes in, what goes out through the pumps, and what should be left in each tank.
- **Sales and cash:** fuel prices, sales in rupees, and the cash and card money of each shift next to what its pumps sold.
- **Credit customers:** fuel given on credit, bills, tax invoices, payments and account statements, and people who pay later the same day.
- **Staff:** who works which shift, attendance, salary advances and salaries, with the money an operator was short.
- **Expenses, cash and banks:** what the station spends, the cash in hand, what goes to the bank, card money on its way, payments for fuel, and loans from people.
- **Reports:** a report of each day, a report of a month or any period with sales, loads, profit and a forecast, and the daily WhatsApp message to the supplier with the order.

Stock runs on meter readings and deliveries only. Neither tank has a dip chart that is known to be right, so stock is shown as an estimate and losses as "Not measured".

## Who does what

| | Pump operator | Manager | Owner |
|---|---|---|---|
| Check the meters before a shift, and enter shift readings, dips and deliveries | Yes | Yes | Yes |
| Hand over the cash and card total of a shift | Yes | Yes | Yes |
| See stock, costs and warnings | | Yes | Yes |
| Count the money, and see sales and what is short or over | | Yes | Yes |
| Enter a slip for fuel on credit | Yes | Yes | Yes |
| See what credit customers owe, make bills, enter payments | | Yes | Yes |
| Set credit limits | | | Yes |
| See their own shifts, attendance and salaries | Yes | Yes | Yes |
| Plan the shifts, mark attendance, give salary advances within the limit, prepare salaries and mark them as paid | | Yes | Yes |
| Set what people earn, approve larger advances and salaries | | | Yes |
| Enter expenses, count the cash in hand, and enter bank deposits, card money, payments for fuel and loans | | Yes | Yes |
| See the report of a day, and send the daily message to the supplier | | Yes | Yes |
| See the profit and the report of a month or a period, and choose which expenses count as a cost | | | Yes |
| Take out a wrong entry of expenses, cash, banks and loans | | On the same day | Yes |
| Set a limit for a type of expense, and see the days above it | | | Yes |
| Enter fuel prices | | Yes | Yes, also for closed days |
| Confirm deliveries, correct typing mistakes, check the tanks for water, close the day | | Yes | Yes |
| Adjust stock | | Up to 10 L alone | Yes |
| Correct the money and the credit slips of a closed day | | Yes, and the owner sees it | Yes |
| Correct anything else of a closed day | | Asks the owner | Approves |
| Set up tanks, pumps, shift times, fuels and holidays | | Yes | Yes |
| Change limits and people | | | Yes |

The meters of a pump are read when each of its shifts ends. The last reading of each nozzle is its closing reading, and the manager closes the day once every shift has its readings or is marked as having none, and its money is counted. The rules for money are in [`docs/sales-and-cash-rules.md`](docs/sales-and-cash-rules.md), those for credit in [`docs/credit-rules.md`](docs/credit-rules.md), those for staff and salaries in [`docs/staff-rules.md`](docs/staff-rules.md), those for expenses, cash, banks and loans in [`docs/expenses-and-bank-rules.md`](docs/expenses-and-bank-rules.md), and those for the reports, the profit and the daily message in [`docs/report-rules.md`](docs/report-rules.md).

Every entry, change and approval is kept in an audit trail that nobody can edit.

## Try it on your computer

You need [Node.js](https://nodejs.org) 22 or newer.

```
npm install
npm run demo
npm run dev
```

`npm run demo` fills in 4 weeks of made-up days, with staff, the salaries of last month, expenses and bank deposits, and prints a password for the sample owner, manager and three operators (`operator`, `operator2` and `operator3`). Then open http://localhost:3000.

Records are kept in the `.data` folder. To start again, stop the system and delete that folder. To try it with an empty station, leave out `npm run demo`: the first page creates the owner's account.

## Run it for a real station

1. Create a Postgres database and set `DATABASE_URL` to its address.
2. Set `SETUP_CODE` to a long code of your own. It is asked for once, when the owner's account is created, so that nobody else can claim the system first.
3. Run `npm run migrate`, then `npm run build` and `npm start`. Run `npm run migrate` again after every update.
4. Put it behind an `https` address, and back the database up every day.

### On Netlify

`netlify.toml` has the build settings, and the build of the live system runs `npm run migrate` by itself. Set `DATABASE_URL` and `SETUP_CODE` in Netlify as secret values for the **Production** context only. Otherwise the build of a pull request could reach the real records. Netlify's free plan runs in Ohio, so create the database in the same region (`aws-us-east-2` at Neon) and use its pooled address.

### The first evening

On the first evening, open **Setup** and enter the litres in each tank and the number on each meter. The next day is the first stock day. Then open **Sales and cash** and enter the price of each fuel. Under **Credit customers**, add each customer with what they already owe and their days to pay. The owner sets their limits. Under **Staff**, add everyone who works at the station and plan the first week. The owner sets what each person earns. Under **Cash and bank**, add the names of the banks, count the cash that is there without the change money for the pumps, and add the people the station owes money to. Under **Expenses**, add the types the station uses. The owner marks the types that are not a cost of the business, such as income tax. Under **Setup**, the owner enters what a litre of the fuel in the tanks had cost, and the manager enters the dealer account number for the daily message. For tax invoices, enter the station's VAT number under **Setup**.

## Values that may still change

The owner changes the limits on the **Limits** page. Tanks, pumps, shift times, fuels, normal daily sales and holidays are on the **Setup** page. The values a new station starts with are all in [`src/domain/defaults.ts`](src/domain/defaults.ts).

## Not in this version

- Dip charts, loss checks and the check of delivered litres. They start once the tanks are calibrated or correct charts are obtained.
- Losses in rupees, which need the loss checks. The commission has no line of its own: it is in the cost of the fuel, which comes from the invoices after the discount.
- Sinhala and Tamil screens for the pump operators.
- Text messages, and sending the daily message without a person: WhatsApp opens with the text, and someone presses send. The order is only part of that message.
- Discounts for credit customers, and text messages or QR codes for credit sales.
- Leave requests, income tax, a check of the minimum wage, and the EPF and ETF forms.
- The balance of bank accounts, cheques until they are cleared, photos of bills, and interest on loans.
- Other products than fuel.

## Checks

```
npm run typecheck
npm run lint
npm test
npm run build
```

`npm test` uses a built-in database. Set `TEST_DATABASE_URL` to run the same tests on a Postgres server. **That database is wiped first.**
