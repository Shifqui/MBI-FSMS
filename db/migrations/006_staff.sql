-- Staff: who works when, attendance, and salaries. Rule numbers W1 to W15 refer to docs/staff-rules.md.

-- W1. Not everyone on the list signs in. Nobody is deleted: left_on is the last working day.
create table staff (
  id int generated always as identity primary key,
  name text not null,
  job text not null,
  at_pumps boolean not null,                             -- works in the shifts of the pumps, or by the day
  phone text,
  epf_no text,
  user_id int unique references app_user,
  started_on date not null,
  left_on date check (left_on >= started_on),
  added_by int not null references app_user,
  added_at timestamptz not null
);

-- W2: what a person earns, from the start of a month. The newest month that has begun counts.
create table staff_pay (
  id int generated always as identity primary key,
  staff_id int not null references staff,
  from_month date not null check (extract(day from from_month) = 1),
  kind text not null check (kind in ('month', 'day', 'shift')),
  rupees numeric(12,2) not null check (rupees > 0),
  allowance numeric(12,2) not null check (allowance >= 0),  -- a month
  day_allowance numeric(10,2) not null check (day_allowance >= 0),  -- for each day the person comes
  overtime_rate numeric(10,2) not null check (overtime_rate >= 0),
  epf boolean not null,
  leave_days numeric(5,1) not null check (leave_days >= 0),
  set_by int not null references app_user,
  set_at timestamptz not null,
  replaced_by_id int references staff_pay
);
create unique index one_staff_pay on staff_pay (staff_id, from_month) where replaced_by_id is null;

-- W3: the plan. pump_shift_id is null for a person who works by the day.
create table roster (
  id int generated always as identity primary key,
  day date not null,
  staff_id int not null references staff,
  pump_shift_id int references pump_shift,
  set_by int not null references app_user,
  set_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user
);
create unique index one_person_on_shift on roster (day, pump_shift_id) where cancelled_at is null and pump_shift_id is not null;
create unique index one_day_of_person on roster (day, staff_id) where cancelled_at is null and pump_shift_id is null;

-- W4: what happened. It keeps the times of the shift, so that new shift times never change it. No times: the whole day.
create table attendance (
  id int generated always as identity primary key,
  staff_id int not null references staff,
  day date not null,
  starts text,
  ends text,
  place text,                                            -- Pump 2 and Pump 3
  status text not null check (status in ('present', 'cover', 'swapped', 'absent', 'leave')),
  overtime_hours numeric(5,2) not null check (overtime_hours >= 0),
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  replaced_by_id int references attendance,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  check ((starts is null) = (ends is null)),
  check (status in ('present', 'cover') or overtime_hours = 0)
);
create unique index one_attendance on attendance (staff_id, day, coalesce(starts, '')) where replaced_by_id is null and cancelled_at is null;
create index attendance_day on attendance (day);

-- W9: money given before the salary. decided_by is null when it is approved without the owner, because it is within the limits.
create table salary_advance (
  id int generated always as identity primary key,
  staff_id int not null references staff,
  rupees numeric(12,2) not null check (rupees > 0),
  given_on date not null,
  note text,
  status text not null check (status in ('waiting', 'approved', 'refused')),
  why text,                                              -- why the manager can't give it without the owner
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  decided_by int references app_user,
  decided_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text
);
create index salary_advance_staff on salary_advance (staff_id);

-- W8: a bonus, or below zero something that is taken off, with the reason
create table salary_extra (
  id int generated always as identity primary key,
  staff_id int not null references staff,
  month date not null check (extract(day from month) = 1),
  rupees numeric(12,2) not null check (rupees <> 0),
  reason text not null,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user
);

-- W10 and W11: the salaries of a month as they were sent to the owner. A line never changes. Salaries that are wrong are taken back and sent again.
create table salary_run (
  id int generated always as identity primary key,
  month date not null check (extract(day from month) = 1),
  short_limit numeric check (short_limit >= 0),          -- W15: a shift that was short by more than this came off these salaries. Null: none did.
  sent_by int not null references app_user,
  sent_at timestamptz not null,
  approved_by int references app_user,
  approved_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text
);
create unique index one_salary_run on salary_run (month) where cancelled_at is null;
create table salary_line (
  id int generated always as identity primary key,
  run_id int not null references salary_run,
  staff_id int not null references staff,
  job text not null,
  kind text not null check (kind in ('month', 'day', 'shift')),
  rate numeric(12,2) not null,
  days numeric(6,2) not null,
  shifts numeric(6,2) not null,
  leave_days numeric(6,2) not null,
  leave_shifts numeric(6,2) not null,
  absent_days numeric(6,2) not null,
  cover_days numeric(6,2) not null,
  present_days numeric(6,2) not null,
  overtime_hours numeric(6,2) not null,
  overtime_rate numeric(10,2) not null,
  day_rate numeric(10,2) not null,                       -- the allowance for each day the person comes
  base numeric(12,2) not null,
  allowance numeric(12,2) not null,
  cover numeric(12,2) not null,
  overtime numeric(12,2) not null,
  day_allowance numeric(12,2) not null,                  -- zero when it is given in cash on the day
  plus numeric(12,2) not null,
  minus numeric(12,2) not null,
  epf_base numeric(12,2) not null,
  epf_staff numeric(12,2) not null,
  epf_station numeric(12,2) not null,
  etf numeric(12,2) not null,
  short numeric(12,2) not null,                          -- W15. Below zero when some of it is given back.
  advance numeric(12,2) not null,
  net numeric(12,2) not null check (net >= 0),
  unique (run_id, staff_id),
  check (net = base + allowance + cover + overtime + day_allowance + plus - minus - epf_staff - short - advance)
);

-- W12: one salary, paid in one go
create table salary_payment (
  id int generated always as identity primary key,
  salary_line_id int not null references salary_line,
  method text not null check (method in ('cash', 'cheque', 'bank')),
  reference text,
  paid_on date not null,
  entered_by int not null references app_user,
  entered_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by int references app_user,
  cancel_reason text
);
create unique index one_salary_payment on salary_payment (salary_line_id) where cancelled_at is null;

do $$
declare t text;
begin
  foreach t in array array['staff', 'staff_pay', 'roster', 'attendance', 'salary_advance', 'salary_extra', 'salary_run', 'salary_line', 'salary_payment']
  loop
    execute format('create trigger keep_rows before delete on %I for each statement execute function refuse_change()', t);
    execute format('create trigger keep_table before truncate on %I for each statement execute function refuse_change()', t);
  end loop;
end $$;
create trigger keep_salary_line before update on salary_line for each statement execute function refuse_change();
