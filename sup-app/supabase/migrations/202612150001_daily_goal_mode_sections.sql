-- Daily goals get one section per tracking mode: s'it ('sitting', unchanged),
-- s'troll ('stroll') and s'quat ('squat'). See src/lib/goals/goalBank.ts.
-- Until this runs, picking a s'troll or s'quat goal fails the insert.
alter table public.daily_goals drop constraint if exists daily_goals_section_check;
alter table public.daily_goals add constraint daily_goals_section_check
  check (section in ('posture', 'exercise', 'sitting', 'stroll', 'squat'));
