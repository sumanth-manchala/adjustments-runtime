import { useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { CurveStudioStageshow } from "./CurveStudioStageshow";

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
            <a
              href="/?demo=stageshow"
              target="_blank"
              rel="noreferrer"
              className="btn btn-secondary btn-sm"
            >
              Open standalone
            </a>
            <button className="btn btn-secondary btn-sm" onClick={() => setRun((n) => n + 1)}>
              <RotateCcw size={13} strokeWidth={1.75} /> Replay
            </button>
            <button className="icon-btn" onClick={onClose} aria-label="Close walkthrough">
              <X size={16} strokeWidth={1.75} />
            </button>
          </div>
        </div>
        <div className="ss-demo-wrap">
          <CurveStudioStageshow key={run} theme={theme} />
        </div>
      </div>
    </div>
  );
}
