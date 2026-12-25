import { useState } from "react";
import { RotateCcw, X } from "lucide-react";
import {
  Badge,
  Bar,
  Button,
  Chart,
  Collapse,
  Count,
  Stage,
  Toast,
  Window,
  type Act,
} from "../kit";

interface DemoState {
  shocked: boolean;
  published: boolean;
  toast: boolean;
  nco: number;
  curve: number[];
}

const BASE_CURVE = [3.17, 3.81, 4.58, 5.07, 4.83, 4.19, 3.65, 3.28, 2.98];
const SHOCK_CURVE = [3.96, 4.76, 5.72, 6.34, 4.83, 4.19, 3.65, 3.28, 2.98];

const INITIAL: DemoState = {
  shocked: false,
  published: false,
  toast: false,
  nco: 268.12,
  curve: BASE_CURVE,
};

const POSTER: DemoState = {
  shocked: true,
  published: true,
  toast: true,
  nco: 292.06,
  curve: SHOCK_CURVE,
};

async function script(a: Act<DemoState>) {
  await a.wait(700);
  await a.move("shock");
  await a.click("shock");
  a.put({ shocked: true, curve: SHOCK_CURVE, nco: 292.06 });
  await a.wait(1700);
  await a.move("publish");
  await a.click("publish");
  a.put({ published: true, toast: true });
  await a.wait(2200);
  a.put({ toast: false });
  await a.wait(450);
  a.put({ shocked: false, published: false, curve: BASE_CURVE, nco: 268.12 });
  await a.wait(600);
}

interface StageshowDemoModalProps {
  theme: "light" | "dark";
  onClose: () => void;
}

export function StageshowDemoModal({ theme, onClose }: StageshowDemoModalProps) {
  const [run, setRun] = useState(0);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-demo" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>Interactive Curve Studio walkthrough (Stageshow)</span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button className="btn btn-secondary btn-sm" onClick={() => setRun((n) => n + 1)}>
              <RotateCcw size={13} strokeWidth={1.75} /> Replay
            </button>
            <button className="icon-btn" onClick={onClose} aria-label="Close walkthrough">
              <X size={16} strokeWidth={1.75} />
            </button>
          </div>
        </div>
        <div className="ss-demo-wrap">
          <Stage<DemoState>
            key={run}
            width={740}
            height={380}
            theme={theme}
            initial={INITIAL}
            poster={POSTER}
            play="loop"
            script={script}
            cursor={{ at: { x: 120, y: 120 }, style: "real", ripple: true }}
            className="cs-demo"
          >
            {(s) => (
              <Window title="Retail Credit · Auto" url="adjustments.internal/retail-credit-9q">
                <div className="cs-demo-body">
                  <div className="cs-demo-head">
                    <div>
                      <div className="cs-demo-kicker">9Q Net charge-offs · Severely Adverse</div>
                      <div className="cs-demo-figure num">
                        <Count value={s.nco} format={(n) => `$${n.toFixed(2)}M`} duration={650} />
                      </div>
                    </div>
                    <Badge tone={s.published ? "success" : s.shocked ? "warning" : "neutral"} dot>
                      {s.published ? "Published · SR 11-7" : s.shocked ? "Sandbox · 1 edit" : "Baseline"}
                    </Badge>
                  </div>

                  <div className="cs-demo-grid">
                    <div className="cs-demo-chartbox">
                      <div className="cs-demo-actions">
                        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ss-text-strong)" }}>
                          PD curve (Q1–Q9)
                        </span>
                        <Button
                          data-target="shock"
                          size="small"
                          variant={s.shocked ? "primary" : "secondary"}
                        >
                          {s.shocked ? "Applied ×1.25" : "×1.25 Mid"}
                        </Button>
                      </div>
                      <Chart data={s.curve} width={360} height={138} max={7.4} area dot show />
                    </div>

                    <div className="cs-demo-side">
                      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--ss-text-strong)" }}>
                        Captured diffs
                      </div>
                      <Collapse open={s.shocked} reveal="drop">
                        <div className="cs-demo-diff">
                          <span>Auto PD · Q1–Q4</span>
                          <Badge tone="warning">×1.25</Badge>
                        </div>
                      </Collapse>
                      <div className="cs-demo-placeholder">
                        <Bar w={168} h={7} r={3.5} tone={2} />
                        <Bar w={132} h={7} r={3.5} tone={1} />
                        <Bar w={152} h={7} r={3.5} tone={1} />
                      </div>
                      <div style={{ marginTop: 6 }}>
                        <Button data-target="publish" variant="primary" size="medium">
                          {s.published ? "Published" : "Publish commit"}
                        </Button>
                      </div>
                    </div>
                  </div>

                  <Toast show={s.toast} style={{ position: "absolute", right: 20, bottom: 18 }}>
                    Immutable commit saved · +$23.94M delta
                  </Toast>
                </div>
              </Window>
            )}
          </Stage>
        </div>
      </div>
    </div>
  );
}
