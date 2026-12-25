# Rehearsal: Curve Studio Stageshow Walkthrough (`CurveStudioStageshow`)

Gold: `chart-scrub` + `hero-demo` (kept pinned bottom-bleed window, single gutter, quiet centered URL bar, `<Chart>` morphing, `<Count>` odometer roll, `<Collapse>` diff reveals, `<Toast>` confirmation, and `compact` redesign; replaced content with `retail_credit_9q` Curve Studio story and FinanceLook teal accent `#2c7a70`).

Beats:
1. `open` (0.0s–0.8s) — Baseline `retail_credit_9q` PD curve, `$268.12M` 9Q NCO, `Baseline` badge, steady `No edits captured yet` slot.
2. `shock` (0.8s–2.5s) — Cursor clicks `×1.25 Mid`, button switches to `×1.25 On`, curve rises Q1–Q4, NCO rolls to `$292.06M`, badge updates to `+$23.94M`, `Auto PD · Q1–Q4 ×1.25` slides in via `<Collapse>`.
3. `overlay` (2.5s–4.2s) — Cursor clicks `+$25M Q4`, button switches to `+$25M On`, curve peaks at Q4, NCO rolls to `$317.06M`, badge updates to `+$48.94M`, `NCO · Q4 pro-rata +$25M` slides in without shifting `Publish commit`.
4. `publish` (4.2s–7.5s) — Cursor clicks `Publish commit`, button transitions to `Published`, badge updates to `Published · SR 11-7`, `<Toast>` confirms `Commit #042 pinned to Iceberg`.
5. `reset` (7.5s–11.0s) — Toast fades out, cursor clicks `Reset`, diffs collapse, curve and NCO return smoothly to `$268.12M` baseline, seamless loop back to `open`.

Loop: ~11.00s (176 frames @ 16 fps in `docs/images/curve-studio-demo.gif`, 339.6 KB; `docs/images/curve-studio-demo.mp4`, 165.4 KB).

Captured:
- Widths: wide (`760×420` at viewport `1280px`), compact phone (`358×320` at viewport `390px`)
- Looks: Light (`FinanceLook` default) and Dark (`ConsoleLook`, `?theme=dark`)
- States: `--states --states-for 12000`
- Reduced motion: `--reduced --still` poster (light and dark)

Gate:
```text
rehearsal passed (necessary, not sufficient: references/verify.md and the fresh eye in review.md still stand)
```
All five captures passed `--gate` with 0 never-intentional lines (light poster exit 0, dark poster exit 0, wide loop 0, wide `--states` 0, compact phone loop 0).

Film:
- `cs-capture-root` collapsed to width 0 (`display: inline-block`) → fixed with `display: block; width: 100%;` and `.cs-show { width: 100%; }`.
- `404` console error on missing `/favicon.ico` → added inline SVG favicon in `apps/adjustments-ui/index.html`.
- `Window` title bar looked unbalanced with both `title` and `url` → removed `title` so the rounded URL pill centers cleanly.
- `Toast` hugged the window's right edge on wide → inset to `right: 48px, bottom: 28px` (inside window padding while preserving the 28px bottom gutter).
- `Publish commit` shifted vertically when diff #2 opened → fixed `.cs-show-diffs` `min-height: 88px` and replaced instant empty swap with fixed-height faded `No edits captured yet` box (`border: 1px solid` to prevent dashed-border resize crawl).
- Phone compact window `326×456` (taller than wide), kicker/badge overlap, `Toast` overlapping `Reset`, `loose stack`, `uneven inset`, and `Toast` mid-rise dipping inside 16px gutter → redesigned compact layout (`358×320`, visible window `326×304`), shortened kicker/badge/toast labels, consolidated compact diffs into a single trailing badge inside `.cs-show-actions`, moved `REST.compact` to `{ x: 205, y: 234 }`, and set `--ss-toast-rise: 0px` on compact.
- Expected kit telemetry: `<Count>` odometer digit wheel emits `jump: span "0".."9" y ±210–260px` on reset inside its overflow mask (not visible to viewers), and `Roll` reports a 0.5px sub-pixel `handoff shift` warning during crossfade.

Assumptions:
- Representative `retail_credit_9q` curve and dollar figures (`$268.12M → $292.06M → $317.06M`) match the live sample scenario narrative.
- Sampling gaps (>27ms) reported by headless Chrome reflect host CPU scheduling during concurrent frame captures; visual playback was filmed with `--slow 2` (20–16 fps scene time) and extracted GIF frames were inspected individually.

Unresolved:
- None.

Not checked:
- Physical touch gestures on a mobile device (only 390px viewport emulation).
