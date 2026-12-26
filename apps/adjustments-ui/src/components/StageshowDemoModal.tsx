import { useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { AccessibleModal } from "./AccessibleModal";
import { CurveStudioStageshow } from "./CurveStudioStageshow";

interface StageshowDemoModalProps {
  theme: "light" | "dark";
  onClose: () => void;
}

export function StageshowDemoModal({ theme, onClose }: StageshowDemoModalProps) {
  const [run, setRun] = useState(0);

  return (
    <AccessibleModal titleId="walkthrough-modal-title" onClose={onClose} className="modal modal-demo">
      <div className="modal-header">
        <h2 id="walkthrough-modal-title" className="modal-title-heading">
          Interactive Curve Studio walkthrough (Stageshow)
        </h2>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <a
            href="/?demo=stageshow"
            target="_blank"
            rel="noreferrer"
            className="btn btn-secondary btn-sm"
          >
            Open standalone
          </a>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRun((n) => n + 1)}>
            <RotateCcw size={13} strokeWidth={1.75} aria-hidden="true" /> Replay
          </button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close walkthrough">
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div
        className="ss-demo-wrap"
        role="img"
        aria-label="Animated Curve Studio walkthrough demonstrating a 1.25x PD shock, plus 25 million dollar Q4 pro-rata overlay, live NCO recalculation, and immutable SR 11-7 Iceberg commit."
      >
        <div aria-hidden="true" style={{ width: "100%", display: "flex", justifyContent: "center" }}>
          <CurveStudioStageshow key={run} theme={theme} />
        </div>
      </div>
    </AccessibleModal>
  );
}
