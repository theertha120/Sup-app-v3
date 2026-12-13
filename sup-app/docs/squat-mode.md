# s’quat: angle-based prototype

This first version adds a third mode in the second tab and an independent guided calibration in s’pot setup. It uses the current roll/pitch readings, without a squat-depth requirement. Counts are labelled **movement cycles**, because bends and sit-to-stands can produce similar torso motion. It does not measure knee angle, hip height, or validate squat depth.

## Try it on a phone

1. Run `npx expo start --dev-client`, then scan the QR code with the existing development build.
2. Connect both s’pots, in the usual shoulder-blade/lower-back positions. End any running session.
3. In s’pot setup, choose s’quat and tap calibrate to open the modal. Capture standing, then a comfortable squat, followed by gentle forward/backward/right/left back changes while holding that squat. Each hold takes 3 seconds. Stand and rest between steps. Finally capture 12 seconds containing a slow down-and-up squat movement, starting with a brief standing pause and returning upright once. Recalibrate after moving the sensors.
4. Review live degrees during capture and saved degrees/dates afterward. Tap numbered steps to revisit or redo them. Changing standing or squat reference invalidates dependent steps in the draft; the last complete saved calibration remains usable until the replacement is complete.
5. In the second tab choose s’quat and tap start. Counting follows the figure’s down-and-up movement automatically; there is no separate standing setup.
6. Lower slowly, reverse direction, and return to standing. Test five cycles, shallow movements, forward bends, and sit-to-stands separately. Record which movements are counted.
7. End s’quat to see the count and a compact back-form percentage summary. Completed reps are saved locally after each rep, so reopening the app restores the latest recorded session without resuming tracking. Starting another session resets the live count; its first completed rep replaces the saved summary. Calibration is saved separately.

Keep the app in the foreground. Backgrounding, disconnection, or a packet gap discards the incomplete attempt. After reconnecting, make a fresh down-and-up movement; an interrupted movement does not count. This prototype does not write squat sessions to Supabase, award XP, or run a background Live Activity.

## Detection and illustration

- Each roll is measured relative to its own standing zero, with wraparound correction. Their average is smoothed to estimate torso excursion.
- A 6° change from the live starting level and 150 ms confirmation filter small movements. A 3° reversal starts the return. Completing the return allows up to 5° variation from the starting level, capped at half the observed movement. These are provisional noise/phase bands, not criteria for adequate squat depth.
- The comfortable squat capture establishes movement direction. A confirmed reversal produces the internal `bottom` phase (shown as **turnaround**), followed by ascending. Only a confirmed return to the live starting level completes a cycle; matching the saved standing zero is not required. A hold without reversal remains descending.
- The figure uses the existing SVG posture poses with animated hip, knee, arm, and trunk geometry. The measured movement range maps torso excursion to an illustrative lowering amount; it has no role as a minimum counting threshold and is not a depth target. Leg positions are not measured.
- Back form reuses the existing seven internal states, including `transition`. Its reference blends from captured standing posture toward the captured comfortable-squat posture as the torso moves. Forward and right form captures made in the squat establish orientation signs. Each cycle’s summary uses its most time-weighted state. These are inherited posture labels, not a validated squat-form assessment.
- No gyroscope or acceleration data is used yet. Use labelled recordings to tune the model before presenting counts as validated squat reps.

## Validation

The last recorded session is stored per account (or guest) under `sup_squat_last_session_v1:<userId>`. Only completed reps are restored; an interrupted partial rep is discarded.

Calibration is stored under `sup_squat_baseline_v2`, including every step’s angles and capture timestamp. The previous standing-only v1 calibration is not accepted; complete the new flow once. The movement step must contain one completed cycle anywhere in the recording; moving again afterward does not invalidate it. Calibration and session counting use the same movement detector.

Synthetic detector tests cover repeated cycles, shallow movement, noise, holds, interrupted attempts, starting away from neutral, and angle wraparound. Provider tests cover real squat holds/movement, reference invalidation, saved timestamps, cancellation, missing prerequisites, old-calibration rejection, mode lifecycle, disconnects, and preservation/reset of the session summary. UI tests cover the modal, live readings, numbered step review, saved results, and capture navigation lock. Physical-device accuracy and animation behaviour still need the phone test above.
