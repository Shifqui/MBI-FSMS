-- R10: the operator who starts a shift reads its meters before pumping. This is only a check: it never changes an opening reading (R5).
create table start_check (
  id int generated always as identity primary key,
  pump_shift_id int not null references pump_shift,
  stock_day_id int not null references stock_day,
  nozzle_id int not null references nozzle,
  reading numeric(14,2) not null check (reading >= 0),
  last_reading numeric(14,2) not null,                   -- the last reading on record when the check was made
  last_seq int not null,                                 -- its meter_entry.seq, which stays the same when it is corrected
  checked_at timestamptz not null,
  checked_by int not null references app_user,
  cause text,                                            -- why it was different, when the last reading was right
  settled_at timestamptz,
  settled_by int references app_user,
  unique (pump_shift_id, stock_day_id, nozzle_id),
  check ((cause is null) = (settled_by is null))
);

-- R4 and R11: the water at the bottom of each tank, every night. The newest row of a day counts, and older ones stay.
create table water_check (
  id int generated always as identity primary key,
  tank_id int not null references tank,
  stock_day_id int not null references stock_day,
  depth_cm numeric(6,2) not null check (depth_cm >= 0),
  checked_at timestamptz not null,
  checked_by int not null references app_user
);

do $$
declare t text;
begin
  foreach t in array array['start_check', 'water_check']
  loop
    execute format('create trigger keep_rows before delete on %I for each statement execute function refuse_change()', t);
    execute format('create trigger keep_table before truncate on %I for each statement execute function refuse_change()', t);
  end loop;
end $$;
create trigger keep_water before update on water_check for each statement execute function refuse_change();
