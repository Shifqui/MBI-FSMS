-- Sales in rupees and the money of each shift. Rule numbers M1 to M10 refer to docs/sales-and-cash-rules.md.

-- M1: the price of a litre from the start of a day. The newest day that has begun counts.
create table fuel_price (
  id int generated always as identity primary key,
  fuel_id int not null references fuel,
  rupees numeric(10,2) not null check (rupees > 0),
  from_day date not null,
  set_by int not null references app_user,
  set_at timestamptz not null,
  replaced_by_id int references fuel_price,
  cancelled_at timestamptz,
  cancelled_by int references app_user
);
create unique index one_fuel_price on fuel_price (fuel_id, from_day) where replaced_by_id is null and cancelled_at is null;

-- M3 and M4: the money one operator hands over for the shifts they worked.
create table handover (
  id int generated always as identity primary key,
  stock_day_id int not null references stock_day,
  operator_id int not null references app_user,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  confirmed_by int references app_user,
  confirmed_at timestamptz,
  note text,                                             -- M7: why the money was short or over
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text,
  check ((confirmed_by is null) = (confirmed_at is null))
);
create index handover_day on handover (stock_day_id);

-- The shifts a handover covers. pump_shift_id is null for a pump that has no shifts and is read once a day.
create table handover_shift (
  id int generated always as identity primary key,
  handover_id int not null references handover,
  pump_id int not null references pump,
  pump_shift_id int references pump_shift
);
create index handover_shift_handover on handover_shift (handover_id);

-- The amounts: what the operator typed, then every count or correction after it. The newest row counts (M4, M9).
create table handover_money (
  id int generated always as identity primary key,
  handover_id int not null references handover,
  cash numeric(14,2) not null check (cash >= 0),
  card numeric(14,2) not null check (card >= 0),
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  reason text
);
create index handover_money_handover on handover_money (handover_id);

-- M2: what each shift sold of each fuel, saved when the day closes. A correction adds a new row and links the old one to it.
create table shift_result (
  id int generated always as identity primary key,
  stock_day_id int not null references stock_day,
  pump_id int not null references pump,
  pump_shift_id int references pump_shift,               -- null for a pump without shifts, and for fuel sold after the last shift
  after_shifts boolean not null,                         -- M8: sold after the last reading of a shift, so it belongs to no operator
  fuel_id int not null references fuel,
  litres numeric(12,2) not null,
  price numeric(10,2) not null,
  rupees numeric(14,2) not null,
  saved_at timestamptz not null,
  replaced_by_id int references shift_result,
  check (not after_shifts or pump_shift_id is null)
);
create unique index one_shift_result on shift_result (stock_day_id, pump_id, coalesce(pump_shift_id, 0), after_shifts, fuel_id) where replaced_by_id is null;

do $$
declare t text;
begin
  foreach t in array array['fuel_price', 'handover', 'handover_shift', 'handover_money', 'shift_result']
  loop
    execute format('create trigger keep_rows before delete on %I for each statement execute function refuse_change()', t);
    execute format('create trigger keep_table before truncate on %I for each statement execute function refuse_change()', t);
  end loop;
end $$;
create trigger keep_handover_shift before update on handover_shift for each statement execute function refuse_change();
create trigger keep_handover_money before update on handover_money for each statement execute function refuse_change();

-- M9: money of a closed day changes the same way as a closed reading, when the owner approves it.
alter table correction_request drop constraint correction_request_kind_check;
alter table correction_request add constraint correction_request_kind_check
  check (kind in ('delivery_litres', 'delivery_cost', 'delivery_cancel', 'starting_figure', 'closing_reading', 'handover_cash', 'handover_card'));
