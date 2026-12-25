import { useState } from "react";
import { ArrowLeft, Moon, RotateCcw, Sun } from "lucide-react";
import {
  Badge,
  Bar,
  Button,
  Chart,
  Collapse,
  Count,
  Roll,
  Stage,
  Text,
  Toast,
  Window,
  type Act,
} from "../kit";
import "./curve-studio-stageshow.css";

interface DemoState {
  shocked: boolean;
  overlaid: boolean;
  published: boolean;
  toast: boolean;
  nco: number;
  curve: number[];
}

const BASE_CURVE = [3.17, 3.81, 4.58, 5.07, 4.83, 4.19, 3.65, 3.28, 2.98];
const SHOCK_CURVE = [3.96, 4.76, 5.72, 6.34, 4.83, 4.19, 3.65, 3.28, 2.98];
const OVERLAY_CURVE = [3.96, 4.76, 5.72, 6.84, 4.83, 4.19, 3.65, 3.28, 2.98];

const INITIAL: DemoState = {
  shocked: false,
  overlaid: false,
  published: false,
  toast: false,
  nco: 268.12,
  curve: BASE_CURVE,
};

const POSTER: DemoState = {
  shocked: true,
  overlaid: true,
  published: true,
  toast: true,
  nco: 317.06,
  curve: OVERLAY_CURVE,
};

const REST = {
  wide: { x: 632, y: 316 },
  compact: { x: 205, y: 234 },
};

const MATRIX_ROWS: [number, number, number, number][] = [
  [76, 54, 48, 42],
  [64, 48, 60, 42],
  [82, 42, 52, 42],
  [58, 56, 46, 42],
];

async function script(a: Act<DemoState>) {
  a.mark("open");
  await a.wait(800);

  a.mark("shock");
  await a.move("shock");
  await a.click("shock");
  a.put({ shocked: true, curve: SHOCK_CURVE, nco: 292.06 });
  await a.wait(1700);

  a.mark("overlay");
  await a.move("overlay");
  await a.click("overlay");
  a.put({ overlaid: true, curve: OVERLAY_CURVE, nco: 317.06 });
  await a.wait(1700);

  a.mark("publish");
  await a.move("publish");
  await a.click("publish");
  a.put({ published: true, toast: true });
  await a.move("rest");
  await a.wait(2200);

  a.mark("reset");
  a.put({ toast: false });
  await a.wait(350);
  await a.move("reset");
  await a.click("reset");
  a.put({
    shocked: false,
    overlaid: false,
    published: false,
    curve: BASE_CURVE,
    nco: 268.12,
  });
  await a.move("rest");
  await a.wait(900);
}

function statusMeta(
  s: DemoState,
  compact: boolean,
): { tone: "neutral" | "warning" | "success"; label: string } {
  if (s.published) return { tone: "success", label: compact ? "Published" : "Published · SR 11-7" };
  if (s.overlaid) return { tone: "warning", label: "+$48.94M" };
  if (s.shocked) return { tone: "warning", label: "+$23.94M" };
  return { tone: "neutral", label: "Baseline" };
}

export interface CurveStudioStageshowProps {
  theme?: "light" | "dark";
}

export function CurveStudioStageshow({ theme = "light" }: CurveStudioStageshowProps) {
  return (
    <Stage<DemoState>
      width={760}
      height={420}
      compact={{ below: 600, width: 358, height: 320 }}
      theme={theme}
      initial={INITIAL}
      poster={POSTER}
      play="loop"
      script={script}
      cursor={{ at: REST, style: "real", ripple: true }}
      className="cs-show"
    >
      {(s, _rect, layout) => {
        const isCompact = layout === "compact";
        const badge = statusMeta(s, isCompact);
        return (
          <>
            <Window
              url="adjustments.internal/retail-credit-9q"
              className="cs-show-win"
            >
              <div className="cs-show-body">
                <div className="cs-show-head">
                  <div className="cs-show-kpi">
                    <div className="cs-show-kicker">
                      {isCompact ? "9Q Net charge-offs" : "9Q Net charge-offs · Severely Adverse"}
                    </div>
                    <div className="cs-show-figure num">
                      <Count
                        value={s.nco}
                        format={(n) => `$${n.toFixed(2)}M`}
                        duration={600}
                      />
                    </div>
                  </div>
                  <Badge tone={badge.tone} dot className="cs-show-badge">
                    <Roll variant="fade">{badge.label}</Roll>
                  </Badge>
                </div>

                <div className="cs-show-grid">
                  <div className="cs-show-chartbox">
                    <div className="cs-show-chart-head">
                      <Text className="cs-show-sec-title">PD curve</Text>
                      <div className="cs-show-btns">
                        <Button
                          data-target="shock"
                          size="small"
                          variant={s.shocked ? "primary" : "secondary"}
                        >
                          {s.shocked ? "×1.25 On" : "×1.25 Mid"}
                        </Button>
                        <Button
                          data-target="overlay"
                          size="small"
                          variant={s.overlaid ? "primary" : "secondary"}
                        >
                          {s.overlaid ? "+$25M On" : "+$25M Q4"}
                        </Button>
                      </div>
                    </div>
                    <div className="cs-show-plot">
                      <Chart
                        data={s.curve}
                        width={isCompact ? 298 : 344}
                        height={isCompact ? 56 : 124}
                        max={7.4}
                        area
                        dot
                        show
                      />
                    </div>
                    <div className="cs-show-axis">
                      <span>Q1</span>
                      <span>Q5</span>
                      <span>Q9</span>
                    </div>
                  </div>

                  <div className="cs-show-side">
                    {!isCompact && (
                      <>
                        <Text className="cs-show-sec-title">Captured diffs</Text>

                        <div className="cs-show-diffs">
                          <div
                            className="cs-show-empty"
                            data-show={!s.shocked && !s.overlaid}
                          >
                            No edits captured yet
                          </div>
                          <Collapse open={s.shocked} reveal="drop">
                            <div className="cs-show-diff">
                              <span className="cs-show-diff-label">Auto PD · Q1–Q4</span>
                              <Badge tone="warning">×1.25</Badge>
                            </div>
                          </Collapse>
                          <Collapse open={s.overlaid} reveal="drop">
                            <div className="cs-show-diff">
                              <span className="cs-show-diff-label">NCO · Q4 pro-rata</span>
                              <Badge tone="warning">+$25M</Badge>
                            </div>
                          </Collapse>
                        </div>
                      </>
                    )}

                    <div className="cs-show-actions">
                      <div className="cs-show-actions-left">
                        <Button data-target="publish" variant="primary" size="medium">
                          {s.published ? "Published" : "Publish commit"}
                        </Button>
                        <Button data-target="reset" variant="ghost" size="small">
                          Reset
                        </Button>
                      </div>
                      {isCompact && (
                        <Badge
                          tone="warning"
                          className="cs-show-compact-badge"
                          data-show={s.shocked || s.overlaid}
                        >
                          <Roll variant="fade">{s.overlaid ? "2 diffs" : "1 diff"}</Roll>
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>

                <div className="cs-show-matrix" data-crop>
                  <div className="cs-show-matrix-row cs-show-matrix-head">
                    <Bar w={68} h={5} r={2.5} tone={4} />
                    <Bar w={46} h={5} r={2.5} tone={4} />
                    <Bar w={46} h={5} r={2.5} tone={4} />
                    <Bar w={38} h={5} r={2.5} tone={4} />
                  </div>
                  {MATRIX_ROWS.map(([a, b, c, d], i) => (
                    <div key={i} className="cs-show-matrix-row">
                      <Bar w={a} h={7} r={3.5} tone={2} />
                      <Bar w={b} h={7} r={3.5} tone={2} />
                      <Bar w={c} h={7} r={3.5} tone={1} />
                      <Bar w={d} h={7} r={3.5} tone={1} />
                    </div>
                  ))}
                </div>
              </div>
            </Window>

            <Toast
              show={s.toast}
              style={{
                position: "absolute",
                right: isCompact ? 16 : 48,
                bottom: isCompact ? 16 : 28,
                zIndex: 20,
              }}
            >
              {isCompact ? "Pinned to Iceberg" : "Commit #042 pinned to Iceberg"}
            </Toast>

            <span
              data-target="rest"
              style={{
                position: "absolute",
                left: REST[layout].x,
                top: REST[layout].y,
                width: 1,
                height: 1,
                pointerEvents: "none",
              }}
            />
          </>
        );
      }}
    </Stage>
  );
}

export function StageshowStandalonePage({
  capture,
  initialTheme,
}: {
  capture: boolean;
  initialTheme: "light" | "dark";
}) {
  const [theme, setTheme] = useState<"light" | "dark">(initialTheme);
  const [run, setRun] = useState(0);

  if (capture) {
    return (
      <div
        className="cs-capture-root"
        data-theme={theme}
        style={{
          margin: 0,
          padding: 0,
          display: "block",
          width: "100%",
          background: theme === "dark" ? "#0e1116" : "#f2f4f7",
        }}
      >
        <CurveStudioStageshow theme={theme} />
      </div>
    );
  }

  return (
    <div className="cs-standalone" data-theme={theme}>
      <div className="cs-standalone-card">
        <div className="cs-standalone-header">
          <div className="cs-standalone-title-wrap">
            <a href="/" className="btn btn-secondary btn-sm">
              <ArrowLeft size={13} strokeWidth={1.75} /> Back to Curve Studio
            </a>
            <div>
              <div className="cs-standalone-title">Curve Studio walkthrough</div>
              <div className="cs-standalone-sub">
                Stageshow choreography · PD shock → Q4 pro-rata overlay → SR 11-7 Iceberg commit
              </div>
            </div>
          </div>
          <div className="cs-standalone-controls">
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
            >
              {theme === "light" ? (
                <>
                  <Moon size={13} strokeWidth={1.75} /> Dark
                </>
              ) : (
                <>
                  <Sun size={13} strokeWidth={1.75} /> Light
                </>
              )}
            </button>
            <button className="btn btn-secondary btn-sm" onClick={() => setRun((n) => n + 1)}>
              <RotateCcw size={13} strokeWidth={1.75} /> Replay
            </button>
          </div>
        </div>
        <div className="cs-standalone-stage">
          <CurveStudioStageshow key={`${theme}-${run}`} theme={theme} />
        </div>
      </div>
    </div>
  );
}
