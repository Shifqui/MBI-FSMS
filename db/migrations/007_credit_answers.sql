-- What the station's owner answered about credit customers on 30 December 2026. Rule numbers K1 to K16 refer to docs/credit-rules.md, M7 and M9 to docs/sales-and-cash-rules.md.

-- The name on the bills, when it is not the name of the system. The others are for tax invoices (K15), exactly as on the VAT certificate.
alter table station add column bill_name text;
alter table station add column vat_name text;
alter table station add column vat_no text;
alter table station add column invoice_code text;
alter table station add column last_invoice int not null default 0 check (last_invoice >= 0);   -- the last number used before the system
alter table station add column supply_place text;

-- K6: each customer has their own number of days
alter table customer add column pay_days int not null default 30 check (pay_days between 1 and 365);
alter table customer add column vat_no text;

-- K2: who received the fuel, an amount in rupees when the slip says one, and vehicles that have no number plate yet
alter table credit_slip add column receiver text;
alter table credit_slip add column rupees numeric(14,2) check (rupees > 0);     -- null: the litres times the price of the day
alter table credit_slip alter column vehicle drop not null;
-- K13: someone who pays later the same day. They are no customer and get no slip from the book.
alter table credit_slip add column person text;
alter table credit_slip alter column customer_id drop not null;
alter table credit_slip alter column slip_no drop not null;
alter table credit_slip add constraint credit_slip_who check (case when customer_id is null then person is not null else slip_no is not null end);

-- K8 and K13: what a payment is for, and the shift that took the money when an operator took it
alter table customer_payment add column bill_id int references bill;
alter table customer_payment add column credit_slip_id int references credit_slip;
alter table customer_payment add column stock_day_id int references stock_day;
alter table customer_payment add column pump_id int references pump;
alter table customer_payment add column pump_shift_id int references pump_shift;
alter table customer_payment alter column customer_id drop not null;
alter table customer_payment add constraint customer_payment_who check (customer_id is not null or credit_slip_id is not null);
alter table customer_payment add constraint customer_payment_shift check ((pump_id is null) = (stock_day_id is null));
create index customer_payment_slip on customer_payment (credit_slip_id);
create index customer_payment_day on customer_payment (stock_day_id);

-- K15: a tax invoice keeps the names, the numbers and the VAT it was made with. A serial is never used twice.
create table tax_invoice (
  id int generated always as identity primary key,
  serial int not null unique,
  number text not null unique,
  bill_id int not null references bill,
  invoice_date date not null,
  vat_percent numeric(5,2) not null check (vat_percent >= 0),
  supply_place text,
  seller_name text not null,
  seller_address text not null,
  seller_phone text,
  seller_vat_no text not null,
  buyer_name text not null,
  buyer_address text not null,
  buyer_phone text,
  buyer_vat_no text not null,
  made_by int not null references app_user,
  made_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text
);
create index tax_invoice_bill on tax_invoice (bill_id);

-- K4 and M9: the manager corrects a closed day alone, and the owner ticks off that they saw it
alter table correction_request add column seen_at timestamptz;
alter table correction_request add column seen_by int references app_user;
-- M7: up to which closed day the owner has seen the money that was short
create table shortage_seen (
  id int generated always as identity primary key,
  up_to date not null,
  seen_by int not null references app_user,
  seen_at timestamptz not null
);

do $$
declare t text;
begin
  foreach t in array array['tax_invoice', 'shortage_seen']
  loop
    execute format('create trigger keep_rows before delete on %I for each statement execute function refuse_change()', t);
    execute format('create trigger keep_table before truncate on %I for each statement execute function refuse_change()', t);
  end loop;
end $$;
