-- Distinguish automatically estimated squat scores from self-reported ratings.
alter table public.exercise_workouts
  add column if not exists source text not null default 'manual';

alter table public.exercise_workouts
  drop constraint if exists exercise_workouts_source_check;
alter table public.exercise_workouts
  add constraint exercise_workouts_source_check check (source in ('manual', 'squat'));
