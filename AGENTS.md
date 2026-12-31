# Working on this project

- The rules this system follows are numbered (T6, R5, C1 ...) in the document "Fuel stock rules for one station". Code comments, tests and `src/domain/defaults.ts` use the same numbers. The rules for sales and cash (M1 to M10) are in `docs/sales-and-cash-rules.md`, those for credit customers (K1 to K16) in `docs/credit-rules.md`, those for staff and salaries (W1 to W15) in `docs/staff-rules.md`, those for expenses, cash, banks and loans (E1 to E14) in `docs/expenses-and-bank-rules.md`, and those for the reports, the profit and the daily message to the supplier (B1 to B13) in `docs/report-rules.md`. When a rule changes, change the document, the code and its test together.
- `src/domain` holds the calculations and has no database or screens in it. `src/server` holds the rules that read and write records. `src/app` and `src/ui` are the screens.
- Every change to records goes through `change()` in `src/server/context.ts`, checks the role with `need()`, and writes an `audit()` entry. Records are replaced or cancelled, never deleted or overwritten (C1). The database refuses deletes.
- Never send expected stock, costs, losses, sales, money that is short, what a customer owes, expenses, cash in hand, banks, loans or reports to a pump operator's screen (P2, P3, M10, K11, E14, B1). The profit and the cost of the fuel that was sold are for the owner only (B2). Strip them on the server, not in the page. An operator sees their own shifts, attendance and approved salaries, and nothing of anyone else's (W13). The only money short they see is what came off their own approved salary (W15).
- This repository is public. Leave real names, the dealer account number, phone numbers, bank account numbers and figures of the station out of it, also in sample data.
- Limits that are still guesses live in `src/domain/defaults.ts` with their status.
- A change to the database is a new file in `db/migrations`. Do not edit one that has been used.
- Text on screens is plain English for people at a fuel station. No rule numbers on screens.
- Checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
