# s’quat: angle-based prototype

This first version adds a third mode in the second tab and an independent guided calibration in s’pot setup. It uses the current roll/pitch readings, without a squat-depth requirement. The UI labels counts as squats; bends and sit-to-stands can still produce similar torso motion. It does not measure knee angle, hip height, or validate squat depth.

## Try it on a phone

1. Run `npx expo start --dev-client`, then scan the QR code with the existing development build.
2. Connect both s’pots, in the usual shoulder-blade/lower-back positions. End any running session.
3. In s’pot setup, choose s’quat and tap calibrate to open the modal. Capture standing, then a comfortable squat, followed by a gentle forward lean and a gentle right lean while holding that squat (these tell the app which way the s’pots face; backward and left leans were dropped because nothing used them). Each hold takes 3 seconds. Stand and rest between steps. Finally capture 12 seconds containing a slow down-and-up squat movement, starting with a brief standing pause and returning upright once. Recalibrate after moving the sensors.
4. Review live degrees during capture and saved degrees/dates afterward. Tap numbered steps to revisit or redo them. Changing standing or squat reference invalidates dependent steps in the draft; the last complete saved calibration remains usable until the replacement is complete.
5. In the second tab choose s’quat and tap start. Counting follows the figure’s down-and-up movement automatically; there is no separate standing setup.
6. Lower slowly, reverse direction, and return to standing. Test five cycles, shallow movements, forward bends, and sit-to-stands separately. Record which movements are counted.
7. End s’quat to see the count and a compact back-form percentage summary. Completed reps are saved locally after each rep, so reopening the app restores the latest recorded session without resuming tracking. Starting another session resets the live count; its first completed rep replaces the saved summary. Calibration is saved separately.

Tracking continues when the app is backgrounded while both s’pots deliver readings and the operating system keeps the app running. A disconnect or packet gap discards the incomplete attempt; make a fresh down-and-up movement after readings resume. Signed-in sessions sync to Supabase. Squats award XP and the session shows live status on supported devices. If the operating system terminates the process, the saved session is closed on relaunch rather than resumed; closed-app movement cannot be recovered.

## Detection and illustration

- Each roll is measured relative to its own standing zero, with wraparound correction. Their average is smoothed to estimate torso excursion.
- A 6° change from the live starting level and 150 ms confirmation filter small movements. A 3° reversal starts the return. Completing the return allows up to 5° variation from the starting level, capped at half the observed movement. These are provisional noise/phase bands, not criteria for adequate squat depth.
- The comfortable squat capture establishes movement direction. A confirmed reversal produces the internal `bottom` phase (shown as **turnaround**), followed by ascending. Only a confirmed return to the live starting level completes a cycle; matching the saved standing zero is not required. A hold without reversal remains descending.
- The figure uses the existing SVG posture poses with animated hip, knee, arm, and trunk geometry. The measured movement range maps torso excursion to an illustrative lowering amount; it has no role as a minimum counting threshold and is not a depth target. Leg positions are not measured.
- Back form reuses the existing seven internal states, including `transition`. Its reference blends from captured standing posture toward the captured comfortable-squat posture as the torso moves. Forward and right form captures made in the squat establish orientation signs. Each cycle’s summary uses its most time-weighted state. These are inherited posture labels, not a validated squat-form assessment.
- No gyroscope or acceleration data is used yet. Use labelled recordings to tune the model before presenting counts as validated squat reps.

## Supabase sync

The schema is recorded in `supabase/migrations/202612160001_squat_sessions.sql`, matching the tables created manually in SQL Editor. No new database changes are required if that SQL has already been run. The migration can also be applied to an empty project or those existing tables.

- Start allocates a UUID and writes a `squat_sessions` row. The UUID is persisted before uploading; retries upsert the same row.
- A completed rep, 20 seconds of live readings, disconnection, and End trigger snapshots. Local recovery snapshots also save every 5 seconds of live readings. Tracked duration includes standing/rest while both sensors stream in the foreground or background, but excludes gaps in sensor readings.
- `form_counts` holds rep counts for the seven internal posture states. It is not time spent in each state. Percentages are computed from these counts.
- Each successful session save is followed by a rebuild of `squat_daily` from all sessions that started on the same phone-local day, including partial progress in running sessions. Daily totals are recomputed rather than incremented. Start-day bounds are stored with the queued session so an offline retry after travel uses its original day.
- Unsent snapshots are retained in `sup_squat_outbox_v1:<userId>` and retried every 20 seconds while the app runs and at the next launch/sign-in. Session and daily writes must both succeed before a completed entry is removed. Writes from this phone are serialized; newer totals cannot be overwritten by an older in-flight snapshot.
- After a process restart, a previously active session is closed at its last locally recorded packet and uploaded; it does not resume tracking or add closed-app time. The last-session summary remains available locally.
- Guest sessions remain local. Queues and writes are scoped to their original signed-in owner. Offline retries do not claim another user's or a guest's sessions.

Phone verification before merging:

1. Start s’quat while signed in. In Supabase Table Editor, confirm one `squat_sessions` row for your user with `is_completed_session = false`.
2. Perform three detected squats, then End. Confirm the same row has `squat_count = 3`, `is_completed_session = true`, and form counts totaling three.
3. Confirm `squat_daily` contains the same totals for the start day. Repeat a session: the daily row should combine both sessions, not duplicate snapshots.
4. Disable internet (keep Bluetooth connected), perform and end another session, then restore internet. Within a retry interval, confirm one additional session and the correct daily totals. Repeat after fully closing/reopening the app while offline.
5. Background the app while both sensors stay connected, perform squats, then return and End. Confirm the count, replay and tracked duration include the background activity. Repeat with a sensor disconnected for 30 seconds: verify that the disconnected gap is excluded and an incomplete rep is not counted.

## Validation

The last recorded session is stored per account (or guest) under `sup_squat_last_session_v1:<userId>`. Only completed reps are restored; an interrupted partial rep is discarded.

Calibration is stored under `sup_squat_baseline_v2`, including every step’s angles and capture timestamp. The previous standing-only v1 calibration is not accepted; complete the new flow once. Calibrations saved by the earlier 7-step flow (with backward and left leans) are converted to the 5-step shape when loaded (`upgradeSquatBaseline`), so they keep working. The movement step must contain one completed cycle anywhere in the recording; moving again afterward does not invalidate it. Calibration and session counting use the same movement detector.

Synthetic detector tests cover repeated cycles, shallow movement, noise, holds, interrupted attempts, starting away from neutral, and angle wraparound. Provider tests cover real squat holds/movement, reference invalidation, saved timestamps, cancellation, missing prerequisites, old-calibration rejection, mode lifecycle, disconnects, and preservation/reset of the session summary. UI tests cover the modal, live readings, numbered step review, saved results, and capture navigation lock. Physical-device accuracy and animation behaviour still need the phone test above.
