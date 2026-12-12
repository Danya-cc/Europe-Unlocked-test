-- Expose a named server-side projection without a second store of availability.
create view booking_intake.vfs_slots with (security_invoker = true) as
select s.id, s.test_only, s.city, o.category, o.vfs_name as subcategory,
       s.visit_date, s.visit_time, s.places, s.available, s.checked_at
from booking_intake.france_calendar_signals s
join booking_intake.france_visa_options o on o.id = s.option_id;

revoke all on booking_intake.vfs_slots from public, anon, authenticated;

alter table booking_intake.requests add column review_by_operator boolean not null default false;
