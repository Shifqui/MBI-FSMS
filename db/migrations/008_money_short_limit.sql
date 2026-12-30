-- W15 in docs/staff-rules.md: money short comes off a salary only when a shift was short by more than a limit.
-- Each month keeps the limit it was sent with, so changing the limit later does not change a salary that is done.

alter table salary_run add column short_limit numeric check (short_limit >= 0);  -- Null: no money short came off these salaries
update salary_run set short_limit = 0 where takes_short;                         -- Before this, every shortage counted
alter table salary_run drop column takes_short;
