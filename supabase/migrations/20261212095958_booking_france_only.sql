-- Validate existing rows as well. Never relabel or delete another route.
alter table booking_intake.requests
  drop constraint requests_route_check,
  add constraint requests_route_check check (route = 'fr_vfs');

alter table applicant_intake.forms
  drop constraint forms_route_check,
  add constraint forms_route_check check (route = 'fr_vfs');
