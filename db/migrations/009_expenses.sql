-- Expenses, cash in hand, bank deposits, card money, payments for fuel, and loans. Rule numbers E1 to E14 refer to docs/expenses-and-bank-rules.md.

-- E11: only the name of a bank. Account numbers don't belong in here.
create table bank_account (
  id int generated always as identity primary key,
  name text not null unique,
  cards_only boolean not null,                           -- used for nothing but the card machines
  active boolean not null default true,
  added_by int not null references app_user,
  added_at timestamptz not null
);

-- E1. limit_rupees: the owner looks at more than this, for one expense or for all of one day together.
create table expense_type (
  id int generated always as identity primary key,
  name text not null unique,
  refreshments boolean not null default false,           -- E5: the money that is worked out from the attendance goes here
  limit_rupees numeric(12,2) check (limit_rupees > 0),
  limit_per text check (limit_per in ('expense', 'day')),
  active boolean not null default true,
  check ((limit_rupees is null) = (limit_per is null))
);
create unique index one_refreshments_type on expense_type (refreshments) where refreshments;
-- What most stations have. The station adds its own on the Expenses page.
insert into expense_type (name, refreshments) values ('Electricity', false), ('Water', false), ('Phone and internet', false), ('Repairs and maintenance', false), ('Cleaning', false), ('Stationery', false),
  ('Transport', false), ('Bank charges', false), ('Staff refreshments', true), ('Other', false);

-- E2 and E4
create table expense (
  id int generated always as identity primary key,
  type_id int not null references expense_type,
  day date not null,
  rupees numeric(14,2) not null check (rupees > 0),
  paid_to text,
  bill_no text,
  note text,
  method text not null check (method in ('cash', 'cheque', 'card', 'bank')),
  bank_id int references bank_account,
  reference text,
  from_attendance boolean not null default false,        -- E5
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  seen_at timestamptz,                                   -- E3: the owner has ticked it off
  seen_by int references app_user,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text,
  check ((method = 'cash') = (bank_id is null))
);
create index expense_day on expense (day);
create unique index one_refreshment_day on expense (day) where from_attendance and cancelled_at is null;

-- E8: the cash that is there at the end of a day. The first one is what the station starts with. What should have been there is worked out every time, so an expense that is entered late still counts.
create table cash_count (
  id int generated always as identity primary key,
  day date not null,
  rupees numeric(14,2) not null check (rupees >= 0),
  note text,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  seen_at timestamptz,
  seen_by int references app_user,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text
);
create unique index one_cash_count on cash_count (day) where cancelled_at is null;

-- E7 and E9: cash that goes to the bank or the owner, or comes from them
create table cash_move (
  id int generated always as identity primary key,
  kind text not null check (kind in ('deposit', 'withdrawal', 'owner_out', 'owner_in')),
  day date not null,
  rupees numeric(14,2) not null check (rupees > 0),
  bank_id int references bank_account,
  way text check (way in ('machine', 'counter')),
  reference text,
  note text,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text,
  check ((kind in ('deposit', 'withdrawal')) = (bank_id is not null)),
  check ((kind = 'deposit') = (way is not null))
);
create index cash_move_day on cash_move (day);

-- E10: card money that reached the bank, and what the bank kept
create table card_receipt (
  id int generated always as identity primary key,
  day date not null,
  bank_id int not null references bank_account,
  rupees numeric(14,2) not null check (rupees > 0),
  charge numeric(12,2) not null check (charge >= 0),
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text
);

-- E12: fuel is paid for before it comes
create table supplier_payment (
  id int generated always as identity primary key,
  day date not null,
  rupees numeric(14,2) not null check (rupees > 0),
  bank_id int not null references bank_account,
  reference text,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text
);

-- E13. old_balance: what the station owed before the system.
create table lender (
  id int generated always as identity primary key,
  name text not null unique,
  phone text,
  old_balance numeric(14,2) not null check (old_balance >= 0),
  added_by int not null references app_user,
  added_at timestamptz not null
);
create table loan_move (
  id int generated always as identity primary key,
  lender_id int not null references lender,
  kind text not null check (kind in ('borrowed', 'repaid')),
  day date not null,
  rupees numeric(14,2) not null check (rupees > 0),
  method text not null check (method in ('cash', 'cheque', 'bank')),
  bank_id int references bank_account,
  reference text,
  due_on date,
  note text,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text,
  check ((method = 'cash') = (bank_id is null)),
  check (kind = 'borrowed' or due_on is null)
);
create index loan_move_lender on loan_move (lender_id);

-- E7: an advance in cash comes out of the cash in hand
alter table salary_advance add column method text not null default 'cash' check (method in ('cash', 'cheque', 'bank'));

do $$
declare t text;
begin
  foreach t in array array['bank_account', 'expense_type', 'expense', 'cash_count', 'cash_move', 'card_receipt', 'supplier_payment', 'lender', 'loan_move']
  loop
    execute format('create trigger keep_rows before delete on %I for each statement execute function refuse_change()', t);
    execute format('create trigger keep_table before truncate on %I for each statement execute function refuse_change()', t);
  end loop;
end $$;
