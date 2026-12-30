-- Reports, and the daily message to the supplier. Rule numbers B1 to B13 refer to docs/report-rules.md.

-- B6: what a litre in the tank at the start had cost. Null: it counts at the cost of the first delivery.
alter table tank_start add column cost_per_litre numeric(12,2) check (cost_per_litre > 0);

-- B8: false for money that is not a cost of the business, such as income tax. It is shown below the profit.
alter table expense_type add column in_profit boolean not null default true;

-- B11: what the daily message holds besides the figures. The station types it in on the Setup page.
alter table station add column dealer_no text;
alter table station add column dealer_name text;                    -- when it is not the name on the bills
alter table station add column message_phone text;                  -- null: the chat is chosen in WhatsApp
alter table fuel add column supplier_code text unique;              -- the supplier's own name for a fuel
update fuel set supplier_code = case name when 'Petrol 92' then 'LP92' when 'Auto Diesel' then 'LAD' end;

-- B12: a message as it was handed to WhatsApp. When one is sent again for the same day, the newest counts.
create table supplier_message (
  id int generated always as identity primary key,
  stock_day_id int not null references stock_day,
  text text not null,
  orders jsonb not null,                                 -- litres by the supplier's code: {"LP92": 6600}
  bowser_no text,
  delivery_day date,
  sent_by int not null references app_user,
  sent_at timestamptz not null,
  cancelled_at timestamptz,                              -- it was not sent after all
  cancelled_by int references app_user,
  check (orders = '{}'::jsonb or (bowser_no is not null and delivery_day is not null))
);
create index supplier_message_day on supplier_message (stock_day_id);
create trigger keep_rows before delete on supplier_message for each statement execute function refuse_change();
create trigger keep_table before truncate on supplier_message for each statement execute function refuse_change();
