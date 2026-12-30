-- R12: the shifts of each pump, in Sri Lankan time. A shift ends on the day it starts.
-- Changed times are new rows, so older days keep the shifts they had (R15).
create table pump_shift (
  id int generated always as identity primary key,
  pump_id int not null references pump,
  starts text not null check (starts ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ends text not null check (ends ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  from_day date,                                         -- null: from the station's first day
  off_from date,                                         -- the first day without it
  set_by int references app_user,
  set_at timestamptz not null,
  check (starts < ends)
);

-- R15: a shift that has no readings, and why. It no longer holds up the close.
create table shift_mark (
  id int generated always as identity primary key,
  pump_shift_id int not null references pump_shift,
  stock_day_id int not null references stock_day,
  why text not null check (why in ('not_worked', 'not_read')),
  note text,
  marked_by int not null references app_user,
  marked_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user
);
create unique index one_shift_mark on shift_mark (pump_shift_id, stock_day_id) where cancelled_at is null;

do $$
declare t text;
begin
  foreach t in array array['pump_shift', 'shift_mark']
  loop
    execute format('create trigger keep_rows before delete on %I for each statement execute function refuse_change()', t);
    execute format('create trigger keep_table before truncate on %I for each statement execute function refuse_change()', t);
  end loop;
end $$;

-- R13: a new kind of meter entry. shift = read when a shift of the nozzle's pump ends. The last one of a day is the
-- nozzle's closing reading (R1). The kind "closing" stays for pumps without shifts, and for days before there were any.
alter table meter_entry drop constraint meter_entry_kind_check;
alter table meter_entry add constraint meter_entry_kind_check check (kind in ('start', 'delivery', 'shift', 'closing', 'test', 'replaced', 'reset', 'rolled_over'));
alter table meter_entry add column pump_shift_id int references pump_shift;
alter table meter_entry add constraint meter_entry_shift_check check ((kind = 'shift') = (pump_shift_id is not null));
create unique index one_shift_reading on meter_entry (nozzle_id, stock_day_id, pump_shift_id)
  where kind = 'shift' and replaced_by_id is null and cancelled_at is null;
