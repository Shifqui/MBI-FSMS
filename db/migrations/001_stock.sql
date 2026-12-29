-- Fuel stock for one station, version 1: meters and deliveries only.
-- Rule numbers (T6, R5, C1 ...) refer to the "Fuel stock rules for one station" document.
-- Dip charts, measured stock and variance are left out on purpose (S4). They get their own migration later.

create table station (
  id int primary key default 1 check (id = 1),
  name text not null,
  created_at timestamptz not null default now()
);

create table app_user (
  id int generated always as identity primary key,
  name text not null,
  username text not null unique check (username = lower(username)),
  role text not null check (role in ('operator', 'manager', 'owner')),
  password_hash text not null,
  active boolean not null default true,
  failed_logins int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);

create table user_session (
  token_hash text primary key,
  user_id int not null references app_user,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

-- Setup: fuels, tanks, pumps. Nothing is deleted, only switched off (T7).
create table fuel (
  id int generated always as identity primary key,
  name text not null unique,
  short_code text not null,
  order_litres numeric(12,2) not null check (order_litres > 0),
  normal_daily_litres numeric(12,2) not null check (normal_daily_litres > 0),
  active boolean not null default true
);

-- off_from: the first stock day on which the tank, pump or nozzle is no longer used.
create table tank (
  id int generated always as identity primary key,
  name text not null unique,
  fuel_id int not null references fuel,
  capacity_litres numeric(12,2) not null check (capacity_litres > 0),
  safe_fill_pct numeric(5,2) not null check (safe_fill_pct > 0 and safe_fill_pct <= 100),
  dead_stock_pct numeric(5,2) not null check (dead_stock_pct >= 0 and dead_stock_pct < safe_fill_pct),
  off_from date
);

create table pump (
  id int generated always as identity primary key,
  name text not null unique
);

create table nozzle (
  id int generated always as identity primary key,
  name text not null,
  pump_id int not null references pump,
  tank_id int not null references tank,
  off_from date,
  unique (pump_id, name)
);

create table stock_day (
  id int generated always as identity primary key,
  day date not null unique,
  closed_at timestamptz,
  closed_by int references app_user
);

-- S3: the starting figure stands at the close of as_of, the day before the tank's first stock day.
create table tank_start (
  id int generated always as identity primary key,
  tank_id int not null references tank,
  litres numeric(12,2) not null check (litres >= 0),
  as_of date not null,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  change_reason text,
  replaced_by_id int references tank_start
);

create table delivery (
  id int generated always as identity primary key,
  root_id int references delivery,          -- the first version of this delivery; null on the first version itself
  stock_day_id int not null references stock_day,
  tank_id int not null references tank,
  arrived_at timestamptz not null,
  supplier text not null,
  invoice_no text not null,
  tanker_no text not null,
  driver text not null,
  invoice_litres numeric(12,2) not null check (invoice_litres > 0),
  cost_per_litre numeric(12,2) check (cost_per_litre > 0),
  status text not null check (status in ('waiting', 'confirmed', 'cancelled')),
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  confirmed_by int references app_user,
  confirmed_at timestamptz,
  change_reason text,
  replaced_by_id int references delivery,
  check (status <> 'confirmed' or (cost_per_litre is not null and confirmed_by is not null))
);

-- Every number read off a nozzle's meter, in the order it happened (seq).
--   start     the first reading ever, when the nozzle is set up
--   delivery  read before a truck unloads (D9)
--   closing   read at the close of the day (R1)
--   test      no reading: litres pumped for a meter test and poured back (R7)
--   replaced, reset, rolled_over   reading = the last number shown, new_reading = the number it starts from again (R6)
create sequence meter_entry_seq;
create table meter_entry (
  id int generated always as identity primary key,
  seq int not null default nextval('meter_entry_seq'),   -- a correction keeps the seq of the entry it replaces
  nozzle_id int not null references nozzle,
  stock_day_id int references stock_day,                 -- null only for a start reading
  kind text not null check (kind in ('start', 'delivery', 'closing', 'test', 'replaced', 'reset', 'rolled_over')),
  reading numeric(14,2) check (reading >= 0),
  new_reading numeric(14,2) check (new_reading >= 0),
  test_litres numeric(12,2) check (test_litres > 0),
  delivery_id int references delivery,                   -- the first version of the delivery
  read_at timestamptz not null,
  note text,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  change_reason text,
  replaced_by_id int references meter_entry,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  check ((kind = 'start') = (stock_day_id is null)),
  check ((kind = 'delivery') = (delivery_id is not null)),
  check ((kind = 'test') = (reading is null)),
  check ((kind = 'test') = (test_litres is not null)),
  check ((kind in ('replaced', 'reset', 'rolled_over')) = (new_reading is not null))
);
create unique index one_closing_reading on meter_entry (nozzle_id, stock_day_id)
  where kind = 'closing' and replaced_by_id is null and cancelled_at is null;
create index meter_entry_day on meter_entry (stock_day_id);

-- S1: the number on the dipstick is kept as it was read and is never turned into litres here.
create table dip (
  id int generated always as identity primary key,
  tank_id int not null references tank,
  stock_day_id int not null references stock_day,
  depth numeric(10,2) not null check (depth >= 0),
  dipped_at timestamptz not null,
  entered_by int not null references app_user,
  entered_at timestamptz not null
);

create table stock_adjustment (
  id int generated always as identity primary key,
  tank_id int not null references tank,
  stock_day_id int not null references stock_day,
  litres numeric(12,2) not null check (litres <> 0),     -- below zero is fuel out
  kind text not null,
  reason text not null,
  status text not null check (status in ('waiting', 'approved', 'refused')),
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  decided_by int references app_user,
  decided_at timestamptz
);

-- Saved when the day closes. A correction adds a new row and links the old one to it (C1).
create table daily_tank_result (
  id int generated always as identity primary key,
  stock_day_id int not null references stock_day,
  tank_id int not null references tank,
  opening numeric(12,2) not null,
  delivered numeric(12,2) not null,
  sold numeric(12,2) not null,
  adjusted numeric(12,2) not null,
  book numeric(12,2) not null,
  saved_at timestamptz not null,
  replaced_by_id int references daily_tank_result,
  check (book = opening + delivered - sold + adjusted)
);
create unique index one_tank_result on daily_tank_result (stock_day_id, tank_id) where replaced_by_id is null;

create table daily_nozzle_result (
  id int generated always as identity primary key,
  stock_day_id int not null references stock_day,
  nozzle_id int not null references nozzle,
  opening_reading numeric(14,2) not null,
  closing_reading numeric(14,2) not null,
  test_litres numeric(12,2) not null,
  sold numeric(12,2) not null,
  saved_at timestamptz not null,
  replaced_by_id int references daily_nozzle_result
);
create unique index one_nozzle_result on daily_nozzle_result (stock_day_id, nozzle_id) where replaced_by_id is null;

-- L4: an alert stays until a delivery clears it.
create table stock_alert (
  id int generated always as identity primary key,
  tank_id int not null references tank,
  level text not null check (level in ('low', 'very_low')),
  raised_at timestamptz not null,
  cleared_at timestamptz
);
create unique index one_open_alert on stock_alert (tank_id) where cleared_at is null;

-- C3: a closed day changes only when the owner approves the manager's request.
create table correction_request (
  id int generated always as identity primary key,
  kind text not null check (kind in ('delivery_litres', 'delivery_cost', 'delivery_cancel', 'starting_figure', 'closing_reading')),
  subject_id int not null,                               -- the row that is wrong: delivery, tank_start or meter_entry
  stock_day_id int references stock_day,
  old_value numeric(14,2) not null,
  new_value numeric(14,2) not null,
  reason text not null,
  status text not null check (status in ('waiting', 'approved', 'refused')),
  asked_by int not null references app_user,
  asked_at timestamptz not null,
  decided_by int references app_user,
  decided_at timestamptz
);

-- C7: a changed limit is a new row with the day it starts. Older rows keep their dates.
create table setting (
  id int generated always as identity primary key,
  name text not null,
  fuel_id int references fuel,
  value text not null,
  valid_from date not null,
  changed_by int references app_user,
  changed_at timestamptz not null
);

create table holiday (
  id int generated always as identity primary key,
  day date not null,
  name text not null,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  removed_by int references app_user,
  removed_at timestamptz
);
create unique index one_holiday on holiday (day) where removed_at is null;

create table audit_entry (
  id int generated always as identity primary key,
  at timestamptz not null,
  user_id int references app_user,
  action text not null,
  summary text not null,
  subject_type text not null,
  subject_id int,
  old_value jsonb,
  new_value jsonb,
  reason text,
  approved_by int references app_user
);
create index audit_entry_at on audit_entry (at desc);

-- C1 and C9: records are never deleted, and nobody can change the audit trail.
create function refuse_change() returns trigger language plpgsql as $$
begin
  raise exception '% on % is not allowed: records are kept', tg_op, tg_table_name;
end $$;

do $$
declare t text;
begin
  foreach t in array array['app_user', 'fuel', 'tank', 'pump', 'nozzle', 'stock_day', 'tank_start', 'delivery', 'meter_entry', 'dip',
    'stock_adjustment', 'daily_tank_result', 'daily_nozzle_result', 'stock_alert', 'correction_request', 'setting', 'holiday', 'audit_entry']
  loop
    execute format('create trigger keep_rows before delete on %I for each statement execute function refuse_change()', t);
    execute format('create trigger keep_table before truncate on %I for each statement execute function refuse_change()', t);
  end loop;
end $$;
create trigger keep_audit before update on audit_entry for each statement execute function refuse_change();
create trigger keep_dip before update on dip for each statement execute function refuse_change();
create trigger keep_setting before update on setting for each statement execute function refuse_change();
