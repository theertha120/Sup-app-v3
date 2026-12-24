-- Permit s’troll updates alongside the existing s’it and s’quat histories.
alter table public.s_updates
  drop constraint if exists s_updates_mode_check;
alter table public.s_updates
  add constraint s_updates_mode_check check (mode in ('desk', 'walk', 'squat'));
