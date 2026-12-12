# s’quat: angle-based prototype

This first version adds a third mode in the second tab and an independent standing calibration in s’pot setup. It uses the current roll/pitch readings, without a squat-depth requirement. Counts are labelled **movement cycles**, because bends and sit-to-stands can produce similar torso motion. It does not measure knee angle, hip height, or validate squat depth.

## Try it on a phone

1. Run `npx expo start --dev-client`, then scan the QR code with the existing development build.
2. Connect both s’pots, in the usual shoulder-blade/lower-back positions. End any running session.
3. In s’pot setup, choose s’quat and capture five standing positions: neutral, forward, backward, right, left. Hold each comfortable position still for 2.5 seconds after tapping capture. Recalibrate after moving the sensors.
4. In the second tab choose s’quat, start, and stand tall briefly until the phase says standing.
5. Lower slowly, reverse direction, and return to standing. Test five cycles, shallow movements, forward bends, and sit-to-stands separately. Record which movements are counted.
6. End s’quat to see the count and the latest ten cycle summaries. Starting another s’quat session clears that summary; restarting the app also clears it. Calibration is saved locally.

Keep the app in the foreground. Backgrounding, disconnection, or a packet gap discards the incomplete attempt. Return to standing after reconnecting. This prototype does not write squat sessions to Supabase, award XP, or run a background Live Activity.

## Detection and illustration

- Each roll is measured relative to its own standing zero, with wraparound correction. Their average is smoothed to estimate torso excursion.
- A 6° departure and 250 ms confirmation filter small movements. A 3° standing band and 3° reversal band provide hysteresis. These are provisional noise/phase bands, not criteria for adequate squat depth.
- The first departure establishes direction for that attempt. A confirmed reversal produces the internal `bottom` phase (shown as **turnaround**), followed by ascending. Only a confirmed return to standing completes a cycle. A hold without reversal remains descending.
- The figure uses the existing SVG posture poses with animated hip, knee, arm, and trunk geometry. A 45° display scale maps torso excursion to an illustrative lowering amount; it has no role in counting and is not a depth target. Leg positions are not measured.
- Back form reuses the existing seven internal states, including `transition`. Each cycle’s summary uses its most time-weighted state. These are inherited posture labels, not a validated squat-form assessment.
- No gyroscope or acceleration data is used yet. Use labelled recordings to tune the model before presenting counts as validated squat reps.

## Validation

Synthetic detector tests cover repeated cycles, shallow movement, noise, holds, interrupted attempts, starting away from neutral, and angle wraparound. Provider tests cover separate calibration, mode lifecycle, disconnects, and preservation/reset of the session summary. Physical-device accuracy and animation behaviour still need the phone test above.
