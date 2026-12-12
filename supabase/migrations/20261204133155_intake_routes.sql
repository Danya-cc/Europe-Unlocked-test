alter table booking_intake.requests add column route text not null default 'fr_vfs'
  check (route in ('fr_vfs','de_visametric','it_vms','it_almaviva'));
