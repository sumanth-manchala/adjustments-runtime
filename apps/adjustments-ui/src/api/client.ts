import { Table, tableFromIPC } from "apache-arrow";
import type {
  AdjustmentRule,
  AttributionResponse,
  CommitResponse,
  DraftResponse,
  EvaluateResponse,
  ModelInfo,
  PersonaType,
  SchemaResponse,
  SessionResponse,
} from "./types";

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${text}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () =>
    jsonFetch<{ status: string; storage_mode: string; db_dialect: string; iceberg_warehouse: string }>("/api/health"),

  listModels: () => jsonFetch<ModelInfo[]>("/api/models"),

  createSession: (model_id: string, snapshot_id?: string, persona?: PersonaType) =>
    jsonFetch<SessionResponse>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({ model_id, snapshot_id: snapshot_id ?? null, persona: persona ?? null }),
    }),

  getSessionStatus: (sessionId: string) =>
    jsonFetch<SessionResponse>(`/api/sessions/${sessionId}/status`),

  getSessionSchema: (sessionId: string) =>
    jsonFetch<SchemaResponse>(`/api/sessions/${sessionId}/schema`),

  evaluate: (sessionId: string, rules: AdjustmentRule[]) =>
    jsonFetch<EvaluateResponse>(`/api/sessions/${sessionId}/evaluate`, {
      method: "POST",
      body: JSON.stringify({ rules }),
    }),

  queryArrow: async (
    sessionId: string,
    payload: {
      stack_hash?: string;
      rules?: AdjustmentRule[];
      group_by: string[];
      filters: Record<string, (string | number)[]>;
      metrics: string[];
    },
  ): Promise<Table> => {
    const res = await fetch(`/api/sessions/${sessionId}/query`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/vnd.apache.arrow.stream",
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Arrow query failed (${res.status}): ${text}`);
    }
    const buf = await res.arrayBuffer();
    return tableFromIPC(new Uint8Array(buf));
  },

  attribution: (
    sessionId: string,
    payload: {
      rules: AdjustmentRule[];
      target_metric: string;
      filters: Record<string, (string | number)[]>;
    },
  ) =>
    jsonFetch<AttributionResponse>(`/api/sessions/${sessionId}/attribution`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  saveDraft: (
    sessionId: string,
    payload: {
      draft_id?: string | null;
      name: string;
      notes: string;
      updated_by: string;
      persona?: PersonaType;
      governance_metadata?: Record<string, string>;
      rules: AdjustmentRule[];
      target_metric: string;
      filters: Record<string, (string | number)[]>;
    },
  ) =>
    jsonFetch<DraftResponse>(`/api/sessions/${sessionId}/drafts`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listAllDrafts: () => jsonFetch<DraftResponse[]>("/api/drafts"),

  listDrafts: (modelId: string) =>
    jsonFetch<DraftResponse[]>(`/api/models/${modelId}/drafts`),

  deleteDraft: (draftId: string) =>
    jsonFetch<{ deleted: boolean; id: string }>(`/api/drafts/${draftId}`, {
      method: "DELETE",
    }),

  commit: (
    sessionId: string,
    payload: {
      name: string;
      rationale: string;
      created_by: string;
      persona?: PersonaType;
      governance_metadata?: Record<string, string>;
      rules: AdjustmentRule[];
      target_metric: string;
      filters: Record<string, (string | number)[]>;
    },
  ) =>
    jsonFetch<CommitResponse>(`/api/sessions/${sessionId}/commit`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listAllCommits: () => jsonFetch<CommitResponse[]>("/api/commits"),

  listCommits: (modelId: string) =>
    jsonFetch<CommitResponse[]>(`/api/models/${modelId}/commits`),

  exportAuditPack: async (
    sessionId: string,
    payload: {
      name?: string;
      rationale?: string;
      created_by?: string;
      persona?: PersonaType;
      governance_metadata?: Record<string, string>;
      rules: AdjustmentRule[];
      target_metric: string;
      group_by?: string[];
      time_axis?: string;
      filters: Record<string, (string | number)[]>;
    },
  ): Promise<{ blob: Blob; filename: string }> => {
    const res = await fetch(`/api/sessions/${sessionId}/export-pack`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Audit pack export failed (${res.status}): ${text}`);
    }
    const disp = res.headers.get("Content-Disposition") ?? "";
    const match = disp.match(/filename="?([^"]+)"?/);
    const filename = match?.[1] ?? `sr11-7-audit-pack-${sessionId}.zip`;
    const blob = await res.blob();
    return { blob, filename };
  },
};

export function formatPeriodLabel(val: string | number, timeAxisName: string): string {
  const s = String(val);
  if (typeof val === "number" || /^\d+$/.test(s)) {
    const low = timeAxisName.toLowerCase();
    if (low.includes("quarter")) return `Q${s}`;
    if (low.includes("month")) return `M${s}`;
    if (low.includes("year")) return `Y${s}`;
  }
  return s;
}

export function isDeltaFavorable(delta: number, polarity?: string | null): boolean {
  return polarity === "higher_is_better" ? delta > 0 : delta < 0;
}

export function formatMetric(value: number, unit: string | null | undefined, signed = false): string {
  if (!Number.isFinite(value)) return "—";
  const sign = signed && value > 0 ? "+" : value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (unit === "pct") {
    return `${sign}${(abs * 100).toFixed(2)}%`;
  }
  if (unit === "usd") {
    return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
  }
  if (unit === "bps") {
    return `${sign}${abs.toFixed(0)} bps`;
  }
  return `${sign}${abs.toLocaleString("en-US", { maximumFractionDigits: 3 })}`;
}
