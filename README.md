# MBI-FSMS

MBI Fuel Station Management System. This first version keeps the **fuel stock** of one station: what comes in, what goes out through the pumps, and what should be left in each tank.

It runs on meter readings and deliveries only. Neither tank has a dip chart that is known to be right, so stock is shown as an estimate and losses as "Not measured".

## Who does what

| | Pump operator | Manager | Owner |
|---|---|---|---|
| Check the meters before a shift, and enter shift readings, dips and deliveries | Yes | Yes | Yes |
| See stock, costs and warnings | | Yes | Yes |
| Confirm deliveries, correct typing mistakes, check the tanks for water, close the day | | Yes | Yes |
| Adjust stock | | Up to 10 L alone | Yes |
| Correct a closed day | | Asks the owner | Approves |
| Set up tanks, pumps, shift times, fuels and holidays | | Yes | Yes |
| Change limits and people | | | Yes |

The meters of a pump are read when each of its shifts ends. The last reading of each nozzle is its closing reading, and the manager closes the day once every shift has its readings or is marked as having none.

Every entry, change and approval is kept in an audit trail that nobody can edit.

## Try it on your computer

You need [Node.js](https://nodejs.org) 22 or newer.

```
npm install
npm run demo
npm run dev
```

`npm run demo` fills in 4 weeks of made-up days and prints a password for the sample owner, manager and operator. Then open http://localhost:3000.

Records are kept in the `.data` folder. To start again, stop the system and delete that folder. To try it with an empty station, leave out `npm run demo`: the first page creates the owner's account.

## Run it for a real station

1. Create a Postgres database and set `DATABASE_URL` to its address.
2. Set `SETUP_CODE` to a long code of your own. It is asked for once, when the owner's account is created, so that nobody else can claim the system first.
3. Run `npm run migrate`, then `npm run build` and `npm start`. Run `npm run migrate` again after every update.
4. Put it behind an `https` address, and back the database up every day.

### On Netlify

`netlify.toml` has the build settings, and the build of the live system runs `npm run migrate` by itself. Set `DATABASE_URL` and `SETUP_CODE` in Netlify as secret values for the **Production** context only. Otherwise the build of a pull request could reach the real records. Netlify's free plan runs in Ohio, so create the database in the same region (`aws-us-east-2` at Neon) and use its pooled address.

### The first evening

On the first evening, open **Setup** and enter the litres in each tank and the number on each meter. The next day is the first stock day.

## Values that may still change

The owner changes the limits on the **Limits** page. Tanks, pumps, shift times, fuels, normal daily sales and holidays are on the **Setup** page. The values a new station starts with are all in [`src/domain/defaults.ts`](src/domain/defaults.ts).

## Not in this version

- Dip charts, loss checks and the check of delivered litres. They start once the tanks are calibrated or correct charts are obtained.
- Losses in rupees and the commission, which need the loss checks.
- Sinhala and Tamil screens for the pump operators.
- Text messages, ordering and sales money.
- Who works which shift, and the sales of each operator.

## Checks

```
npm run typecheck
npm run lint
npm test
npm run build
```

`npm test` uses a built-in database. Set `TEST_DATABASE_URL` to run the same tests on a Postgres server. **That database is wiped first.**
