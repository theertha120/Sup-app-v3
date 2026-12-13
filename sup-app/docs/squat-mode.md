# s’quat: angle-based prototype

This first version adds a third mode in the second tab and an independent guided calibration in s’pot setup. It uses the current roll/pitch readings, without a squat-depth requirement. Counts are labelled **movement cycles**, because bends and sit-to-stands can produce similar torso motion. It does not measure knee angle, hip height, or validate squat depth.

## Try it on a phone

1. Run `npx expo start --dev-client`, then scan the QR code with the existing development build.
2. Connect both s’pots, in the usual shoulder-blade/lower-back positions. End any running session.
3. In s’pot setup, choose s’quat and tap calibrate to open the modal. Capture standing, then a comfortable squat, followed by gentle forward/backward/right/left back changes while holding that squat. Each hold takes 3 seconds. Stand and rest between steps. Finally capture 12 seconds containing a slow down-and-up squat movement, starting with a brief standing pause and returning upright once. Recalibrate after moving the sensors.
4. Review live degrees during capture and saved degrees/dates afterward. Tap numbered steps to revisit or redo them. Changing standing or squat reference invalidates dependent steps in the draft; the last complete saved calibration remains usable until the replacement is complete.
5. In the second tab choose s’quat, start, and stand tall briefly until the phase says standing. If it stays on “stand tall to begin” while you are upright, tap “set standing position” and pause briefly. This re-zeros the current session only, preserving relative form references and completed counts; it does not overwrite saved calibration.
6. Lower slowly, reverse direction, and return to standing. Test five cycles, shallow movements, forward bends, and sit-to-stands separately. Record which movements are counted.
7. End s’quat to see the count and the latest ten cycle summaries. Starting another s’quat session clears that summary; restarting the app also clears it. Calibration is saved locally.

Keep the app in the foreground. Backgrounding, disconnection, or a packet gap discards the incomplete attempt. Return to standing after reconnecting. This prototype does not write squat sessions to Supabase, award XP, or run a background Live Activity.

## Detection and illustration

- Each roll is measured relative to its own standing zero, with wraparound correction. Their average is smoothed to estimate torso excursion.
- A 6° departure and 250 ms confirmation filter small movements. A 3° standing band and 3° reversal band provide hysteresis. These are provisional noise/phase bands, not criteria for adequate squat depth.
- The comfortable squat capture establishes movement direction. A confirmed reversal produces the internal `bottom` phase (shown as **turnaround**), followed by ascending. Only a confirmed return to standing completes a cycle. A hold without reversal remains descending.
- The figure uses the existing SVG posture poses with animated hip, knee, arm, and trunk geometry. The measured movement range maps torso excursion to an illustrative lowering amount; it has no role as a minimum counting threshold and is not a depth target. Leg positions are not measured.
- Back form reuses the existing seven internal states, including `transition`. Its reference blends from captured standing posture toward the captured comfortable-squat posture as the torso moves. Forward and right form captures made in the squat establish orientation signs. Each cycle’s summary uses its most time-weighted state. These are inherited posture labels, not a validated squat-form assessment.
- No gyroscope or acceleration data is used yet. Use labelled recordings to tune the model before presenting counts as validated squat reps.

## Validation

Calibration is stored under `sup_squat_baseline_v2`, including every step’s angles and capture timestamp. The previous standing-only v1 calibration is not accepted; complete the new flow once. The movement step must contain one completed cycle anywhere in the recording; moving again afterward does not invalidate it. Calibration uses a 5° return band and 150 ms confirmation to allow a less exact return upright. Session counting retains the 3° return band and 250 ms confirmation.

Synthetic detector tests cover repeated cycles, shallow movement, noise, holds, interrupted attempts, starting away from neutral, and angle wraparound. Provider tests cover real squat holds/movement, reference invalidation, saved timestamps, cancellation, missing prerequisites, old-calibration rejection, mode lifecycle, disconnects, and preservation/reset of the session summary. UI tests cover the modal, live readings, numbered step review, saved results, and capture navigation lock. Physical-device accuracy and animation behaviour still need the phone test above.
