-- Fuel on credit, bills and payments. Rule numbers K1 to K12 refer to docs/credit-rules.md.

-- Printed at the top of a bill
alter table station add column address text;
alter table station add column phone text;

-- K1 and K10. Nothing is deleted, only switched off.
create table customer (
  id int generated always as identity primary key,
  name text not null unique,
  person text,
  phone text,
  address text,
  credit_limit numeric(14,2) check (credit_limit >= 0),  -- null until the owner sets it
  old_balance numeric(14,2) not null default 0 check (old_balance >= 0),
  active boolean not null default true,
  added_by int not null references app_user,
  added_at timestamptz not null
);

-- K2: fuel given on credit. A correction adds a new row and links the old one to it (C1).
create table credit_slip (
  id int generated always as identity primary key,
  customer_id int not null references customer,
  stock_day_id int not null references stock_day,
  pump_id int not null references pump,
  pump_shift_id int references pump_shift,               -- null for a pump without shifts
  fuel_id int not null references fuel,
  vehicle text not null,
  slip_no text not null,
  litres numeric(12,2) not null check (litres > 0),
  status text not null check (status in ('counted', 'waiting', 'refused')),   -- waiting: forgotten until its day was closed, so the owner decides (K4)
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  change_reason text,
  replaced_by_id int references credit_slip,
  cancelled_at timestamptz,
  cancelled_by int references app_user
);
create index credit_slip_day on credit_slip (stock_day_id);
create index credit_slip_customer on credit_slip (customer_id);

-- K6 and K7: a bill keeps the price and the rupees it was made with
create table bill (
  id int generated always as identity primary key,
  customer_id int not null references customer,
  up_to date not null,
  due_on date not null,
  made_by int not null references app_user,
  made_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text
);
create index bill_customer on bill (customer_id);
create table bill_line (
  id int generated always as identity primary key,
  bill_id int not null references bill,
  credit_slip_id int not null references credit_slip,
  price numeric(10,2) not null,
  rupees numeric(14,2) not null
);
create index bill_line_bill on bill_line (bill_id);
create index bill_line_slip on bill_line (credit_slip_id);

-- K8: a payment belongs to the customer, not to one bill. It pays off the oldest bill first.
create table customer_payment (
  id int generated always as identity primary key,
  customer_id int not null references customer,
  rupees numeric(14,2) not null check (rupees > 0),
  method text not null check (method in ('cash', 'cheque', 'card', 'bank')),
  reference text,
  paid_on date not null,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text
);
create index customer_payment_customer on customer_payment (customer_id);

do $$
declare t text;
begin
  foreach t in array array['customer', 'credit_slip', 'bill', 'bill_line', 'customer_payment']
  loop
    execute format('create trigger keep_rows before delete on %I for each statement execute function refuse_change()', t);
    execute format('create trigger keep_table before truncate on %I for each statement execute function refuse_change()', t);
  end loop;
end $$;
create trigger keep_bill_line before update on bill_line for each statement execute function refuse_change();

-- K4: slips of a closed day change when the owner approves it
alter table correction_request drop constraint correction_request_kind_check;
alter table correction_request add constraint correction_request_kind_check
  check (kind in ('delivery_litres', 'delivery_cost', 'delivery_cancel', 'starting_figure', 'closing_reading', 'handover_cash', 'handover_card', 'credit_litres', 'credit_cancel', 'credit_add'));
