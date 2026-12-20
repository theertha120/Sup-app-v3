-- Keep s'quat updates separate from the existing s'it update history.
alter table public.s_updates
  add column if not exists mode text not null default 'desk';

alter table public.s_updates
  drop constraint if exists s_updates_mode_check;
alter table public.s_updates
  add constraint s_updates_mode_check check (mode in ('desk', 'squat'));
