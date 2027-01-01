# AGENTS.md — Guidelines for Coding Agents

This file captures the engineering, environment, design, and accessibility standards for `adjustments-runtime`. Follow these rules on every change.

---

## 1. Environment & Tooling (Zero Host OS Dependencies)
- **Use Pixi for everything** (`pixi.toml` + `pixi.lock`). Never rely on Homebrew, `apt-get`, system Python, system Node, or system PostgreSQL.
- Every local tool (`python 3.11`, `postgresql`, `nodejs`, `pnpm`, `ffmpeg`, `ty`, `pytest`, `uvicorn`) lives inside `.pixi/envs/default/bin/`.
- **Registry-agnostic setup:** Keep `apps/adjustments-ui` on `pnpm` with `pnpm-lock.yaml` **gitignored** (never committed — `pnpm` solves locally against the user's configured npm registry on first `pixi run setup`) and keep `pixi.toml` / `pixi.lock` 100% pure `conda-forge` (zero `[pypi-dependencies]`); corporate Artifactory mirrors are configured via `~/.pixi/config.toml` and `~/.npmrc`, never committed.
- **Pure-Python helpers:** Keep operational scripts (`scripts/dev.py`, `scripts/pg_local.py`) in Python stdlib—do not add new `bash` or GNU coreutils dependencies.
- **Root-container safety:** `scripts/dev.py` must automatically fall back to `--mode local` (SQLite) when running as UID 0 (`root`), since PostgreSQL refuses to run as root.
- **No WebSockets / No SSE:** Corporate networks frequently block WebSockets and SSE. Use standard HTTP polling (`/api/sessions/{id}/status`) and binary HTTP Arrow IPC streams (`application/vnd.apache.arrow.stream`).

---

## 2. Python Standards (`ty` + `pytest`)
- **Static type checking uses Astral `ty`** (`ty.toml`, `pixi run typecheck`).
- Do **not** leave `# type: ignore[...]` workarounds where proper narrowing, runtime validation, or `typing.cast` solves the issue cleanly.
- Every `AdjustmentModel` must declare semantic PyArrow field metadata via `adjust_sdk.tag_field(...)` (`role`, `label`, `editable`, `unit`, `agg`, `weight_col`, `polarity`, `min_val`, `max_val`)—never hardcode model dimensions, scenario column names, or time axes in the runtime or UI.
- Before finishing any Python or full-stack change, run:
  ```bash
  pixi run check       # ty check + SQLite pytest + UI build
  pixi run check --pg  # include PostgreSQL SqlCatalog integration tests
  ```

---

## 3. UI Design & Stageshow Rules
- **Design system:** `apps/adjustments-ui` follows the installed `stageshow` skill (`.agents/skills/stageshow/SKILL.md`):
  - Light default: `FinanceLook` (warm paper canvas `#f6f5f4`, crisp `#ffffff` surfaces, quiet teal accent `#2c7a70`).
  - Dark toggle: `ConsoleLook` / `DarkHero` (stepped charcoal surfaces `#111317` / `#16191f`, lit teal accent `#4fd1c5`).
- Keep `CurveStudioStageshow.tsx` passing all Stageshow `--gate` checks (`wide`, `compact` phone `390px`, `--states`, `--reduced --still` light & dark) if modified, and re-film README media via `pixi run film-demo`.

---

## 4. Accessibility Standards (WCAG 2.1 AA — Mandatory)

Every UI feature and refactor **must** satisfy WCAG 2.1 Level AA in **both Light and Dark themes**:

### 4.1 Color Contrast & Non-Color Cues
- **Normal text (< 18px):** ≥ **4.5:1** contrast against its actual rendered background (`--ss-surface`, `--ss-canvas`, `--ss-chrome`, or chip/badge fills).
- **Large text (≥ 18px bold / ≥ 24px) & UI borders/icons:** ≥ **3.0:1**.
- Keep `--ss-text-faint` at or above **4.5:1** in both themes (Light ≤ `#5f6b76`, Dark ≥ `#919ba8`).
- **Never convey meaning by color alone:** Every positive/negative delta must include an explicit sign (`+`/`-`) or status text/icon in addition to green/red polarity coloring.

### 4.2 Keyboard Navigation & Focus Management
- **Full keyboard parity:** Every interactive canvas/graph action (Curve Studio drags, period locking, shocks, overlays) must have an accessible keyboard path (`Tab`, `ArrowUp`/`ArrowDown` with `Shift` acceleration, `L` to lock, plus the Precision Form and Paste Vector alternatives).
- **Visible focus rings:** Never write `outline: none` without an equally prominent `:focus-visible` indicator (`outline: 2px solid var(--ss-accent); outline-offset: 2px;`).
- **Skip link & landmarks:** Keep the `<a href="#main-content" className="skip-link">Skip to main content</a>` link and semantic landmarks (`<nav>`, `<main>`, `<header>`, `<aside>`, `<h1>`/`<h2>`).

### 4.3 Dialogs, Tabs, Forms & Live Regions
- **Modals:** Always use `<AccessibleModal titleId="..." onClose={...}>` (`apps/adjustments-ui/src/components/AccessibleModal.tsx`) so every dialog has `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `Escape`-to-close, focus trap, and focus restoration on close.
- **Tabs:** Pair `role="tablist"`, `role="tab"`, `aria-selected`, `aria-controls`, Left/Right arrow switching, and `role="tabpanel"` with `aria-labelledby`.
- **Forms:** Every `<input>`, `<select>`, and `<textarea>` must be programmatically labeled via `<label htmlFor="...">` (or wrapped in `<label>` / explicit `aria-label`).
- **Icon-only buttons:** Always provide `aria-label` (never rely solely on `title`) and set `aria-hidden="true"` on decorative SVG/Lucide icons inside labeled controls.
- **Custom sliders & toggles:** Sliders (`role="slider"`) must set `aria-valuemin`, `aria-valuemax`, `aria-valuenow`, and `aria-valuetext`. Toggle buttons/chips must set `aria-pressed`; expandable tree rows must set `aria-expanded`.
- **Live updates:** Error banners use `role="alert" aria-live="assertive"`; toast notifications and async status badges announce via `role="status" aria-live="polite"`.

### 4.4 Charts & Reduced Motion
- Enable ECharts built-in accessibility (`aria: { enabled: true }`) on every ECharts instance.
- Respect `prefers-reduced-motion: reduce` in CSS (`@media (prefers-reduced-motion: reduce)`) and disable JS/ECharts animations when reduced motion is active.

### 4.5 Verification
- After UI changes, verify both Light and Dark themes pass `axe-core` WCAG 2.1 AA (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`) with **0 violations** on the main workspace and open modals, plus `pixi run ui-build`.

---

## 5. Responsive & 14-Inch Laptop Layout Discipline
Most CCAR modellers work on 14-inch corporate laptops (`1280×720` at 150% Windows scaling, `1366×768`, `1440×820`, and `1512×860` MacBook Pro 14"). Keep the UI comfortable on those viewports:
- **Zero horizontal overflow:** Never allow the document or TopBar to overflow horizontally at `1280×720` with both sidebars open.
- **Collapsible side rails:** Preserve the Left (`#nav-rail`) and Right (`#inspector-rail`) toggle controls in `TopBar` (`aria-expanded` + `aria-controls`) and keep `ResizeObserver` wired on all ECharts instances so charts reflow immediately when toggling focus mode.
- **Above-the-fold budget at `1280×720`:** Keep model-driven controls (Scenario picker, Input/Output pickers, collapsible Slice Dimension accordions, and Axes & Matrix) inside `SessionSidebar` rather than adding a top filter bar above `.workspace-scroll`, keeping the Curve Studio shaper bar, SR 11-7 waterfall, and top of the Forecast Matrix visible above the `720px` fold.
- **Session immutability:** Model and Iceberg Snapshot are chosen upfront in `AdjustmentWorkbench` (`+ New adjustment`) and remain read-only/locked inside an open session.
- **Viewport-safe modals:** Every `.modal` must keep `max-height: calc(100dvh - 32px)` with scrollable `.modal-body` so dialogs never clip vertically on `720px`-tall screens.
