from __future__ import annotations

import csv
import io
import json
import os
import zipfile
from typing import Any

import django
import pyarrow as pa
import pyarrow.ipc as pa_ipc
import pytest

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "app.settings")
django.setup()

from django.core.management import call_command
from django.test import Client as DjangoHttpClient
from rest_framework.test import APIClient

from adjust_sdk import AdjustmentRule, canonical_rules_hash
from app.models import RegisteredModel
from app.runtime import reset_runtime
from examples.seed_iceberg import seed_all


class ApiTestClient:
    """Thin adapter around DRF APIClient supporting httpx-style `json=` kwargs."""

    __test__ = False

    def __init__(self) -> None:
        self._client = APIClient()

    def get(self, url: str) -> Any:
        return self._client.get(url)

    def post(self, url: str, json: Any = None) -> Any:  # noqa: A002
        return self._client.post(url, data=json, format="json")

    def delete(self, url: str) -> Any:
        return self._client.delete(url)


TestClient = ApiTestClient


def _parse_arrow(content: bytes) -> pa.Table:
    with pa_ipc.open_stream(io.BytesIO(content)) as reader:
        return reader.read_all()


@pytest.fixture(scope="module")
def client():
    reset_runtime()
    call_command("migrate", verbosity=0)
    RegisteredModel.objects.all().delete()
    call_command("bootstrap_dev", verbosity=0)
    seed_all(reset=True)
    yield ApiTestClient()


def test_health_and_models(client: TestClient):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"

    models_r = client.get("/api/models")
    assert models_r.status_code == 200
    models = {m["model_id"]: m for m in models_r.json()}
    assert "retail_credit_9q" in models
    assert "cre_stress_9q" in models
    assert "ppnr_9q" in models
    assert len(models["retail_credit_9q"]["snapshots"]) == 2
    assert len(models["cre_stress_9q"]["snapshots"]) == 2
    assert len(models["ppnr_9q"]["snapshots"]) == 2


def test_retail_recursive_cascade_and_arrow_ipc(client: TestClient):
    sess_r = client.post("/api/sessions", json={"model_id": "retail_credit_9q"})
    assert sess_r.status_code == 200
    sess = sess_r.json()
    sid = sess["session_id"]

    status_r = client.get(f"/api/sessions/{sid}/status")
    assert status_r.status_code == 200
    assert status_r.json()["status"] == "READY"
    assert status_r.json()["row_count"] > 0

    schema_r = client.get(f"/api/sessions/{sid}/schema")
    assert schema_r.status_code == 200
    schema_data = schema_r.json()
    assert schema_data["manifest"]["scenario_axis"]["name"] == "scenario"
    time_axis_names = [t["name"] for t in schema_data["manifest"]["time_axes"]]
    assert time_axis_names == ["quarter", "projection_year"]
    assert schema_data["manifest"]["time_axis"]["name"] == "quarter"
    dim_names = [d["name"] for d in schema_data["manifest"]["dimensions"]]
    assert "product" in dim_names and "fico_band" in dim_names
    assert "scenario" not in dim_names

    # Query grouped by secondary string time_axis (projection_year: Y1, Y2, Y3)
    yr_r = client.post(
        f"/api/sessions/{sid}/query",
        json={
            "group_by": ["projection_year"],
            "filters": {"scenario": ["Severely Adverse"]},
            "metrics": ["nco"],
        },
    )
    assert yr_r.status_code == 200
    yr_tbl = _parse_arrow(yr_r.content)
    assert yr_tbl.num_rows == 3
    assert set(yr_tbl.column("projection_year").to_pylist()) == {"Y1", "Y2", "Y3"}

    # Apply a Q2 PD shock on Auto <660 -> must cascade into Q3+ surviving balance and Q1+ provision
    rules = [
        {
            "id": "r1",
            "name": "Auto Subprime Q2 PD x1.5",
            "enabled": True,
            "filters": {"scenario": ["Severely Adverse"], "product": ["Auto"], "fico_band": ["<660"], "quarter": [2]},
            "target_metric": "pd",
            "operation": "multiply",
            "value": 1.5,
            "allocation": "direct",
            "rationale": "Used car depreciation shock",
        }
    ]
    eval_r = client.post(f"/api/sessions/{sid}/evaluate", json={"rules": rules})
    assert eval_r.status_code == 200
    stack_hash = eval_r.json()["stack_hash"]

    # Second eval hits LRU cache
    eval_hit = client.post(f"/api/sessions/{sid}/evaluate", json={"rules": rules})
    assert eval_hit.status_code == 200
    assert eval_hit.json()["cache_hit"] is True

    q_r = client.post(
        f"/api/sessions/{sid}/query",
        json={
            "stack_hash": stack_hash,
            "group_by": ["quarter"],
            "filters": {"scenario": ["Severely Adverse"], "product": ["Auto"], "fico_band": ["<660"]},
            "metrics": ["start_balance", "end_balance", "nco", "acl", "provision"],
        },
    )
    assert q_r.status_code == 200
    assert q_r.headers["content-type"] == "application/vnd.apache.arrow.stream"
    tbl = _parse_arrow(q_r.content)
    assert tbl.num_rows == 9
    df = tbl.to_pandas().sort_values("quarter").reset_index(drop=True)

    # Q2 NCO rises, Q3 start_balance falls due to higher Q2 defaults (recursive roll-forward)
    assert df.loc[df["quarter"] == 2, "nco_delta"].iloc[0] > 0
    assert df.loc[df["quarter"] == 3, "start_balance_delta"].iloc[0] < 0
    assert df.loc[df["quarter"] == 1, "acl_delta"].iloc[0] > 0


def test_pro_rata_overlay_attribution_and_commit(client: TestClient):
    sess = client.post("/api/sessions", json={"model_id": "retail_credit_9q"}).json()
    sid = sess["session_id"]

    overlay_amt = 25.0
    rules = [
        {
            "id": "r1",
            "name": "Auto PD +20%",
            "enabled": True,
            "filters": {"scenario": ["Severely Adverse"], "product": ["Auto"]},
            "target_metric": "pd",
            "operation": "multiply",
            "value": 1.2,
            "allocation": "direct",
            "rationale": "Macro stress",
        },
        {
            "id": "r2",
            "name": "Mortgage Q4 NCO Overlay +$25M",
            "enabled": True,
            "filters": {"scenario": ["Severely Adverse"], "product": ["Mortgage"], "quarter": [4]},
            "target_metric": "nco_overlay",
            "operation": "add",
            "value": overlay_amt,
            "allocation": "pro_rata",
            "rationale": "Management overlay",
        },
    ]

    # Verify exact pro-rata allocation sums to +$25M on Mortgage Q4
    q_r = client.post(
        f"/api/sessions/{sid}/query",
        json={
            "rules": rules,
            "group_by": ["product"],
            "filters": {"scenario": ["Severely Adverse"], "product": ["Mortgage"], "quarter": [4]},
            "metrics": ["nco", "nco_overlay"],
        },
    )
    assert q_r.status_code == 200
    tbl = _parse_arrow(q_r.content)
    df = tbl.to_pandas()
    assert abs(df["nco_overlay_delta"].iloc[0] - overlay_amt) < 1e-6
    assert abs(df["nco_delta"].iloc[0] - overlay_amt) < 1e-6

    # Verify attribution waterfall reconciles: base + sum(deltas) == final
    attr_r = client.post(
        f"/api/sessions/{sid}/attribution",
        json={
            "rules": rules,
            "target_metric": "nco",
            "filters": {"scenario": ["Severely Adverse"]},
        },
    )
    assert attr_r.status_code == 200
    steps = attr_r.json()["steps"]
    assert len(steps) == 4  # Base, r1, r2, Final
    base = steps[0]["value"]
    sum_deltas = sum(s["delta"] for s in steps if s["type"] == "delta")
    final = steps[-1]["value"]
    assert abs((base + sum_deltas) - final) < 1e-4

    # Save, update, list, and delete mutable draft
    draft_r = client.post(
        f"/api/sessions/{sid}/drafts",
        json={
            "name": "WIP Auto Shock",
            "notes": "Initial curve tweak",
            "updated_by": "test-modeler",
            "rules": rules[:1],
            "target_metric": "nco",
            "filters": {"scenario": ["Severely Adverse"]},
        },
    )
    assert draft_r.status_code == 200
    draft_id = draft_r.json()["id"]

    upd_r = client.post(
        f"/api/sessions/{sid}/drafts",
        json={
            "draft_id": draft_id,
            "name": "WIP Auto + Mortgage",
            "notes": "Added pro-rata overlay",
            "updated_by": "test-modeler",
            "rules": rules,
            "target_metric": "nco",
            "filters": {"scenario": ["Severely Adverse"]},
        },
    )
    assert upd_r.status_code == 200
    assert upd_r.json()["id"] == draft_id
    assert upd_r.json()["summary"]["rule_count"] == 2

    drafts_r = client.get("/api/models/retail_credit_9q/drafts")
    assert drafts_r.status_code == 200
    assert any(d["id"] == draft_id for d in drafts_r.json())

    del_r = client.delete(f"/api/drafts/{draft_id}")
    assert del_r.status_code == 200
    assert del_r.json()["deleted"] is True

    # Commit & retrieve SR 11-7 audit record
    commit_r = client.post(
        f"/api/sessions/{sid}/commit",
        json={
            "name": "CCAR Q4 Overlay Package",
            "rationale": "Submitted for MRM review",
            "created_by": "test-modeler",
            "rules": rules,
            "target_metric": "nco",
            "filters": {"scenario": ["Severely Adverse"]},
        },
    )
    assert commit_r.status_code == 200
    commit_id = commit_r.json()["id"]

    hist_r = client.get("/api/models/retail_credit_9q/commits")
    assert hist_r.status_code == 200
    assert any(c["id"] == commit_id for c in hist_r.json())


def test_second_model_cre_generic_schema(client: TestClient):
    sess = client.post("/api/sessions", json={"model_id": "cre_stress_9q"}).json()
    sid = sess["session_id"]

    schema = client.get(f"/api/sessions/{sid}/schema").json()
    assert schema["manifest"]["scenario_axis"]["name"] == "macro_scenario"
    assert [t["name"] for t in schema["manifest"]["time_axes"]] == ["quarter"]
    dim_names = [d["name"] for d in schema["manifest"]["dimensions"]]
    assert dim_names == ["property_type", "metro_tier", "ltv_bucket"]

    rules = [
        {
            "id": "cre1",
            "name": "Office NOI Haircut +15%",
            "enabled": True,
            "filters": {"macro_scenario": ["Severely Adverse"], "property_type": ["Office"]},
            "target_metric": "noi_haircut",
            "operation": "add",
            "value": 0.15,
            "allocation": "direct",
            "rationale": "Refinancing pressure",
        }
    ]
    q_r = client.post(
        f"/api/sessions/{sid}/query",
        json={
            "rules": rules,
            "group_by": ["property_type"],
            "filters": {"macro_scenario": ["Severely Adverse"]},
            "metrics": ["expected_loss", "rwa_impact"],
        },
    )
    assert q_r.status_code == 200
    df = _parse_arrow(q_r.content).to_pandas()
    office_delta = df.loc[df["property_type"] == "Office", "expected_loss_delta"].iloc[0]
    ind_delta = df.loc[df["property_type"] == "Industrial", "expected_loss_delta"].iloc[0]
    assert office_delta > 0
    assert abs(ind_delta) < 1e-9


def test_third_model_ppnr_polarity_and_math(client: TestClient):
    sess = client.post("/api/sessions", json={"model_id": "ppnr_9q"}).json()
    sid = sess["session_id"]

    schema = client.get(f"/api/sessions/{sid}/schema").json()
    cols = schema["manifest"]["columns"]
    assert schema["manifest"]["scenario_axis"]["name"] == "scenario"
    assert [t["name"] for t in schema["manifest"]["time_axes"]] == ["quarter", "projection_year"]
    assert cols["ppnr"]["polarity"] == "higher_is_better"
    assert cols["nii"]["polarity"] == "higher_is_better"
    assert cols["non_interest_expense"]["polarity"] == "higher_is_worse"

    rules = [
        {
            "id": "ppnr1",
            "name": "Deposit Beta x1.25 (Q1-Q4)",
            "enabled": True,
            "filters": {"scenario": ["Severely Adverse"], "quarter": [1, 2, 3, 4]},
            "target_metric": "deposit_beta",
            "operation": "multiply",
            "value": 1.25,
            "allocation": "direct",
            "rationale": "Faster deposit repricing",
        },
        {
            "id": "ppnr2",
            "name": "OpEx Overlay +$40M (Q4)",
            "enabled": True,
            "filters": {"scenario": ["Severely Adverse"], "quarter": [4]},
            "target_metric": "opex_overlay",
            "operation": "add",
            "value": 40.0,
            "allocation": "pro_rata",
            "rationale": "Legal / OpRisk stress",
        },
    ]
    q_r = client.post(
        f"/api/sessions/{sid}/query",
        json={
            "rules": rules,
            "group_by": [],
            "filters": {"scenario": ["Severely Adverse"]},
            "metrics": ["nii", "non_interest_expense", "ppnr"],
        },
    )
    assert q_r.status_code == 200
    df = _parse_arrow(q_r.content).to_pandas()
    # Higher deposit beta reduces NII; +40M OpEx overlay raises expenses by exactly +40M
    assert df["nii_delta"].iloc[0] < 0
    assert abs(df["non_interest_expense_delta"].iloc[0] - 40.0) < 1e-6
    assert abs(df["ppnr_delta"].iloc[0] - (df["nii_delta"].iloc[0] - 40.0)) < 1e-6


def test_invalid_column_rejected(client: TestClient):
    sess = client.post("/api/sessions", json={"model_id": "cre_stress_9q"}).json()
    sid = sess["session_id"]
    q_r = client.post(
        f"/api/sessions/{sid}/query",
        json={"group_by": ["nonexistent_col"], "filters": {}},
    )
    assert q_r.status_code == 400


def test_schema_economic_bounds_and_clamping(client: TestClient):
    # Verify min_val / max_val metadata exposed across all 3 models
    expected_bounds = {
        "retail_credit_9q": {
            "pd": (0.0, 0.99),
            "lgd": (0.0, 1.0),
            "prepay_rate": (0.0, 0.99),
            "nco_overlay": (-200.0, 200.0),
        },
        "cre_stress_9q": {
            "pd": (0.0, 0.95),
            "lgd": (0.0, 0.95),
            "noi_haircut": (0.0, 0.90),
            "loss_overlay": (-200.0, 200.0),
        },
        "ppnr_9q": {
            "deposit_beta": (0.0, 1.0),
            "loan_yield": (0.0, 0.30),
            "fee_multiplier": (0.25, 2.50),
            "opex_overlay": (-250.0, 250.0),
        },
    }

    sessions: dict[str, str] = {}
    for model_id, bounds_map in expected_bounds.items():
        sid = client.post("/api/sessions", json={"model_id": model_id}).json()["session_id"]
        sessions[model_id] = sid
        schema = client.get(f"/api/sessions/{sid}/schema").json()
        cols = schema["manifest"]["columns"]
        for metric, (lo, hi) in bounds_map.items():
            assert cols[metric]["min_val"] == lo
            assert cols[metric]["max_val"] == hi

    # Retail: override pd above 0.99 and nco_overlay below -200.0 -> clamped in SDK
    retail_sid = sessions["retail_credit_9q"]
    clamp_rules = [
        {
            "id": "b1",
            "name": "Extreme PD Override",
            "enabled": True,
            "filters": {
                "scenario": ["Severely Adverse"],
                "product": ["Auto"],
                "fico_band": ["<660"],
                "vintage": ["2024"],
                "region": ["West"],
                "quarter": [1],
            },
            "target_metric": "pd",
            "operation": "override",
            "value": 5.0,
            "allocation": "direct",
        },
        {
            "id": "b2",
            "name": "Extreme Negative Overlay",
            "enabled": True,
            "filters": {
                "scenario": ["Severely Adverse"],
                "product": ["Auto"],
                "fico_band": ["<660"],
                "vintage": ["2024"],
                "region": ["West"],
                "quarter": [1],
            },
            "target_metric": "nco_overlay",
            "operation": "override",
            "value": -999.0,
            "allocation": "direct",
        },
    ]
    q_r = client.post(
        f"/api/sessions/{retail_sid}/query",
        json={
            "rules": clamp_rules,
            "group_by": ["quarter"],
            "filters": {
                "scenario": ["Severely Adverse"],
                "product": ["Auto"],
                "fico_band": ["<660"],
                "vintage": ["2024"],
                "region": ["West"],
                "quarter": [1],
            },
            "metrics": ["pd", "nco_overlay"],
        },
    )
    assert q_r.status_code == 200
    df = _parse_arrow(q_r.content).to_pandas()
    assert abs(df["pd_adj"].iloc[0] - 0.99) < 1e-9
    assert abs(df["nco_overlay_adj"].iloc[0] - (-200.0)) < 1e-9

    # PPNR: override fee_multiplier below 0.25 -> clamped to 0.25; loan_yield to 0.28 stays 0.28 (<= 0.30)
    ppnr_sid = sessions["ppnr_9q"]
    ppnr_rules = [
        {
            "id": "p1",
            "name": "Fee Multiplier Floor Test",
            "enabled": True,
            "filters": {"scenario": ["Baseline"], "quarter": [1]},
            "target_metric": "fee_multiplier",
            "operation": "override",
            "value": 0.05,
            "allocation": "direct",
        },
        {
            "id": "p2",
            "name": "Loan Yield Within Upper Bound",
            "enabled": True,
            "filters": {"scenario": ["Baseline"], "quarter": [1]},
            "target_metric": "loan_yield",
            "operation": "override",
            "value": 0.28,
            "allocation": "direct",
        },
    ]
    pq_r = client.post(
        f"/api/sessions/{ppnr_sid}/query",
        json={
            "rules": ppnr_rules,
            "group_by": ["quarter"],
            "filters": {"scenario": ["Baseline"], "quarter": [1]},
            "metrics": ["fee_multiplier", "loan_yield"],
        },
    )
    assert pq_r.status_code == 200
    pdf = _parse_arrow(pq_r.content).to_pandas()
    assert abs(pdf["fee_multiplier_adj"].iloc[0] - 0.25) < 1e-9
    assert abs(pdf["loan_yield_adj"].iloc[0] - 0.28) < 1e-9


def test_locked_scopes_and_allocation_modes(client: TestClient):
    sess = client.post("/api/sessions", json={"model_id": "retail_credit_9q"}).json()
    sid = sess["session_id"]

    # Hash changes when locked_scopes or weight_col change
    base_rule = AdjustmentRule(
        id="h1",
        name="Overlay",
        filters={"scenario": ["Severely Adverse"], "product": ["Mortgage"]},
        target_metric="nco_overlay",
        operation="add",
        value=30.0,
        allocation="pro_rata",
    )
    locked_rule = base_rule.model_copy(update={"locked_scopes": [{"quarter": [1, 2]}]})
    weighted_rule = base_rule.model_copy(update={"allocation": "weight_col", "weight_col": "q0_balance"})
    assert canonical_rules_hash([base_rule]) != canonical_rules_hash([locked_rule])
    assert canonical_rules_hash([base_rule]) != canonical_rules_hash([weighted_rule])

    # 1) pro_rata with Q1 & Q2 locked: Q1 & Q2 deltas == 0, unlocked Q3..Q9 sum to exact +$36M
    total_delta = 36.0
    for mode, extra in [
        ("pro_rata", {}),
        ("equal", {}),
        ("weight_col", {"weight_col": "q0_balance"}),
    ]:
        rule = {
            "id": f"lock-{mode}",
            "name": f"Mortgage Overlay ({mode})",
            "enabled": True,
            "filters": {"scenario": ["Severely Adverse"], "product": ["Mortgage"]},
            "locked_scopes": [{"quarter": [1, 2]}],
            "target_metric": "nco_overlay",
            "operation": "add",
            "value": total_delta,
            "allocation": mode,
            **extra,
        }
        q_r = client.post(
            f"/api/sessions/{sid}/query",
            json={
                "rules": [rule],
                "group_by": ["quarter"],
                "filters": {"scenario": ["Severely Adverse"], "product": ["Mortgage"]},
                "metrics": ["nco_overlay", "nco"],
            },
        )
        assert q_r.status_code == 200
        df = _parse_arrow(q_r.content).to_pandas().sort_values("quarter").reset_index(drop=True)

        locked_df = df[df["quarter"].isin([1, 2])]
        unlocked_df = df[~df["quarter"].isin([1, 2])]

        assert (locked_df["nco_overlay_delta"].abs() < 1e-9).all()
        assert (locked_df["nco_delta"].abs() < 1e-9).all()
        assert abs(unlocked_df["nco_overlay_delta"].sum() - total_delta) < 1e-6
        assert abs(unlocked_df["nco_delta"].sum() - total_delta) < 1e-6

        if mode == "equal":
            # Every unlocked quarter has identical row count, so each unlocked quarter gets equal share (36/7)
            expected_per_q = total_delta / 7.0
            for val in unlocked_df["nco_overlay_delta"].tolist():
                assert abs(val - expected_per_q) < 1e-6

    # 2) All matching rows locked -> safe no-op with 0 delta
    all_locked_rule = {
        "id": "lock-all",
        "name": "Fully Locked",
        "enabled": True,
        "filters": {"scenario": ["Severely Adverse"], "product": ["Auto"], "quarter": [1]},
        "locked_scopes": [{"quarter": [1]}],
        "target_metric": "nco_overlay",
        "operation": "add",
        "value": 50.0,
        "allocation": "pro_rata",
    }
    q_noop = client.post(
        f"/api/sessions/{sid}/query",
        json={
            "rules": [all_locked_rule],
            "group_by": [],
            "filters": {"scenario": ["Severely Adverse"], "product": ["Auto"], "quarter": [1]},
            "metrics": ["nco_overlay", "nco"],
        },
    )
    assert q_noop.status_code == 200
    noop_df = _parse_arrow(q_noop.content).to_pandas()
    assert abs(noop_df["nco_overlay_delta"].iloc[0]) < 1e-9
    assert abs(noop_df["nco_delta"].iloc[0]) < 1e-9


def test_export_sr11_7_audit_pack_zip(client: TestClient):
    sess = client.post("/api/sessions", json={"model_id": "retail_credit_9q"}).json()
    sid = sess["session_id"]

    rules = [
        {
            "id": "exp1",
            "name": "Auto PD +15%",
            "enabled": True,
            "filters": {"scenario": ["Severely Adverse"], "product": ["Auto"]},
            "target_metric": "pd",
            "operation": "multiply",
            "value": 1.15,
            "allocation": "direct",
            "rationale": "Stress calibration",
        },
        {
            "id": "exp2",
            "name": "Mortgage Q3-Q9 Overlay +$20M (Q1-Q2 locked)",
            "enabled": True,
            "filters": {"scenario": ["Severely Adverse"], "product": ["Mortgage"]},
            "locked_scopes": [{"quarter": [1, 2]}],
            "target_metric": "nco_overlay",
            "operation": "add",
            "value": 20.0,
            "allocation": "pro_rata",
            "rationale": "Management judgment",
        },
    ]

    resp = client.post(
        f"/api/sessions/{sid}/export-pack",
        json={
            "name": "CCAR Q4 SR 11-7 Package",
            "rationale": "Submitted to MRM Committee",
            "created_by": "qa-auditor",
            "rules": rules,
            "target_metric": "nco",
            "group_by": ["product"],
            "time_axis": "quarter",
            "filters": {"scenario": ["Severely Adverse"]},
        },
    )
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/zip"
    cd = resp.headers["content-disposition"]
    assert 'attachment; filename="sr11-7-audit-pack-retail_credit_9q-' in cd
    assert cd.endswith('.zip"')

    with zipfile.ZipFile(io.BytesIO(resp.content), "r") as zf:
        names = set(zf.namelist())
        assert names == {
            "audit_manifest.json",
            "rules.json",
            "attribution_waterfall.csv",
            "cohort_matrix.csv",
        }

        manifest = json.loads(zf.read("audit_manifest.json").decode("utf-8"))
        assert manifest["session_id"] == sid
        assert manifest["model_id"] == "retail_credit_9q"
        assert manifest["model_version"] == "2026.Q4"
        assert manifest["snapshot_id"] == sess["snapshot_id"]
        assert manifest["target_metric"] == "nco"
        assert manifest["created_by"] == "qa-auditor"
        assert manifest["name"] == "CCAR Q4 SR 11-7 Package"
        assert manifest["rationale"] == "Submitted to MRM Committee"
        assert manifest["filters"] == {"scenario": ["Severely Adverse"]}
        assert manifest["summary"]["rule_count"] == 2
        assert manifest["summary"]["total_delta"] > 0
        assert f"sr11-7-audit-pack-retail_credit_9q-{manifest['stack_hash']}.zip" in cd

        rules_out = json.loads(zf.read("rules.json").decode("utf-8"))
        assert len(rules_out) == 2
        assert rules_out[1]["locked_scopes"] == [{"quarter": [1, 2]}]

        wf_rows = list(csv.DictReader(io.StringIO(zf.read("attribution_waterfall.csv").decode("utf-8"))))
        assert len(wf_rows) == 4  # Base, exp1, exp2, Final
        assert [r["type"] for r in wf_rows] == ["base", "delta", "delta", "total"]
        base_v = float(wf_rows[0]["value"])
        deltas_v = sum(float(r["delta"]) for r in wf_rows if r["type"] == "delta")
        final_v = float(wf_rows[-1]["value"])
        assert abs((base_v + deltas_v) - final_v) < 1e-4

        mx_rows = list(csv.DictReader(io.StringIO(zf.read("cohort_matrix.csv").decode("utf-8"))))
        assert len(mx_rows) == 27  # 3 products x 9 quarters
        assert {"product", "quarter", "nco_base", "nco_adj", "nco_delta", "nco_delta_pct"}.issubset(
            set(mx_rows[0].keys())
        )

    # Also verify fallback when group_by and time_axis are omitted -> [first_dim, primary_time_axis]
    resp_fallback = client.post(
        f"/api/sessions/{sid}/export-pack",
        json={
            "rules": rules,
            "filters": {"scenario": ["Severely Adverse"]},
        },
    )
    assert resp_fallback.status_code == 200
    with zipfile.ZipFile(io.BytesIO(resp_fallback.content), "r") as zf:
        mx_fb = list(csv.DictReader(io.StringIO(zf.read("cohort_matrix.csv").decode("utf-8"))))
        assert len(mx_fb) == 27
        assert "product" in mx_fb[0] and "quarter" in mx_fb[0]


def test_workbench_global_drafts_and_commits_listing(client: TestClient):
    s_retail = client.post("/api/sessions", json={"model_id": "retail_credit_9q"}).json()
    s_ppnr = client.post("/api/sessions", json={"model_id": "ppnr_9q"}).json()

    d_resp = client.post(
        f"/api/sessions/{s_retail['session_id']}/drafts",
        json={
            "name": "Workbench Retail WIP",
            "notes": "Testing workbench draft listing",
            "updated_by": "analyst-a",
            "rules": [],
            "target_metric": "nco",
            "filters": {"scenario": ["Severely Adverse"]},
        },
    )
    assert d_resp.status_code == 200

    c_resp = client.post(
        f"/api/sessions/{s_ppnr['session_id']}/commit",
        json={
            "name": "Workbench PPNR Commit",
            "rationale": "Testing workbench commit listing",
            "created_by": "analyst-b",
            "rules": [],
            "target_metric": "ppnr",
            "filters": {"scenario": ["Severely Adverse"]},
        },
    )
    assert c_resp.status_code == 200

    all_drafts = client.get("/api/drafts").json()
    all_commits = client.get("/api/commits").json()
    assert any(d["name"] == "Workbench Retail WIP" and d["model_id"] == "retail_credit_9q" for d in all_drafts)
    assert any(c["name"] == "Workbench PPNR Commit" and c["model_id"] == "ppnr_9q" for c in all_commits)


def test_persona_sessions_statement_metadata_and_governance(client: TestClient):
    models = {m["model_id"]: m for m in client.get("/api/models").json()}
    assert models["ppnr_9q"]["default_persona"] == "finance"
    assert models["retail_credit_9q"]["default_persona"] == "risk"
    assert models["cre_stress_9q"]["default_persona"] == "risk"

    # Default persona inherits from model ("finance" for ppnr_9q)
    s_fin = client.post("/api/sessions", json={"model_id": "ppnr_9q"}).json()
    assert s_fin["persona"] == "finance"
    sid = s_fin["session_id"]

    # Schema exposes statement_group, statement_order, and overlay_input generically
    schema = client.get(f"/api/sessions/{sid}/schema").json()
    cols = schema["manifest"]["columns"]
    assert cols["nii"]["statement_group"] == "Revenue"
    assert cols["nii"]["statement_order"] == 1
    assert cols["non_interest_expense"]["statement_group"] == "Expense"
    assert cols["non_interest_expense"]["overlay_input"] == "opex_overlay"
    assert cols["ppnr"]["statement_group"] == "Summary"
    assert cols["ppnr"]["statement_order"] == 4

    # Persist persona + governance_metadata on draft, commit, and export-pack
    gov = {
        "gl_line": "FR Y-14A PPNR - Non-Interest Expense",
        "variance_category": "Strategic Initiative",
        "approver": "ALCO / CFO",
    }
    draft = client.post(
        f"/api/sessions/{sid}/drafts",
        json={
            "name": "Q4 Finance OpEx Plan",
            "notes": "Top-down OpEx reduction",
            "updated_by": "fpa-lead",
            "persona": "finance",
            "governance_metadata": gov,
            "rules": [],
            "target_metric": "ppnr",
            "filters": {"scenario": ["Severely Adverse"]},
        },
    ).json()
    assert draft["persona"] == "finance"
    assert draft["governance_metadata"] == gov

    commit = client.post(
        f"/api/sessions/{sid}/commit",
        json={
            "name": "Q4 Finance Final",
            "rationale": "ALCO approved",
            "created_by": "fpa-lead",
            "persona": "finance",
            "governance_metadata": gov,
            "rules": [],
            "target_metric": "ppnr",
            "filters": {"scenario": ["Severely Adverse"]},
        },
    ).json()
    assert commit["persona"] == "finance"
    assert commit["governance_metadata"] == gov

    exp = client.post(
        f"/api/sessions/{sid}/export-pack",
        json={
            "name": "Q4 Finance Pack",
            "rationale": "ALCO approved",
            "created_by": "fpa-lead",
            "persona": "finance",
            "governance_metadata": gov,
            "rules": [],
            "target_metric": "ppnr",
            "filters": {"scenario": ["Severely Adverse"]},
        },
    )
    assert exp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(exp.content), "r") as zf:
        manifest = json.loads(zf.read("audit_manifest.json").decode("utf-8"))
        assert manifest["persona"] == "finance"
        assert manifest["governance_metadata"] == gov

    # Also verify explicit persona override (e.g., finance persona on retail_credit_9q)
    s_override = client.post(
        "/api/sessions",
        json={"model_id": "retail_credit_9q", "persona": "finance"},
    ).json()
    assert s_override["persona"] == "finance"
    retail_fin_sid = s_override["session_id"]

    # Verify editable_by and visible_to metadata on retail_credit_9q
    r_schema = client.get(f"/api/sessions/{retail_fin_sid}/schema").json()["manifest"]["columns"]
    assert r_schema["pd"]["editable_by"] == ["risk"]
    assert r_schema["nco_overlay"]["editable_by"] == ["risk", "finance"]
    assert r_schema["default_balance"]["visible_to"] == ["risk"]
    assert r_schema["nco"]["visible_to"] == ["risk", "finance"]

    # Finance persona cannot edit Risk-only `pd` -> HTTP 403
    forbid_resp = client.post(
        f"/api/sessions/{retail_fin_sid}/evaluate",
        json={
            "rules": [
                {
                    "id": "r_forbid",
                    "name": "Unauthorized PD shock",
                    "enabled": True,
                    "filters": {"scenario": ["Severely Adverse"]},
                    "target_metric": "pd",
                    "operation": "multiply",
                    "value": 1.2,
                    "allocation": "direct",
                }
            ]
        },
    )
    assert forbid_resp.status_code == 403
    assert "not editable by 'finance'" in forbid_resp.json()["detail"]

    # Finance persona CAN edit shared `nco_overlay` -> HTTP 200
    allow_resp = client.post(
        f"/api/sessions/{retail_fin_sid}/evaluate",
        json={
            "rules": [
                {
                    "id": "r_allow",
                    "name": "Allowed NCO overlay",
                    "enabled": True,
                    "filters": {"scenario": ["Severely Adverse"], "quarter": [4]},
                    "target_metric": "nco_overlay",
                    "operation": "add",
                    "value": 10.0,
                    "allocation": "pro_rata",
                }
            ]
        },
    )
    assert allow_resp.status_code == 200

    # Risk persona on ppnr_9q cannot edit Finance-only `fee_multiplier` -> HTTP 403
    s_ppnr_risk = client.post(
        "/api/sessions",
        json={"model_id": "ppnr_9q", "persona": "risk"},
    ).json()
    ppnr_risk_forbid = client.post(
        f"/api/sessions/{s_ppnr_risk['session_id']}/evaluate",
        json={
            "rules": [
                {
                    "id": "p_forbid",
                    "name": "Unauthorized fee multiplier",
                    "enabled": True,
                    "filters": {"scenario": ["Severely Adverse"]},
                    "target_metric": "fee_multiplier",
                    "operation": "multiply",
                    "value": 1.1,
                    "allocation": "direct",
                }
            ]
        },
    )
    assert ppnr_risk_forbid.status_code == 403
    assert "not editable by 'risk'" in ppnr_risk_forbid.json()["detail"]


def test_registered_model_and_django_admin(client: TestClient):
    # RegisteredModel table is seeded with all 3 models
    assert RegisteredModel.objects.filter(is_active=True).count() == 3

    # Deactivating a model in Django ORM immediately hides it from /api/models
    cre = RegisteredModel.objects.get(model_id="cre_stress_9q")
    cre.is_active = False
    cre.save(update_fields=["is_active"])
    try:
        models_r = client.get("/api/models")
        assert models_r.status_code == 200
        ids = {m["model_id"] for m in models_r.json()}
        assert "cre_stress_9q" not in ids
        assert {"retail_credit_9q", "ppnr_9q"}.issubset(ids)
    finally:
        cre.is_active = True
        cre.save(update_fields=["is_active"])

    # Dev superuser (admin / admin) can log into Django Admin and browse metadata tables
    admin_client = DjangoHttpClient()
    assert admin_client.login(username="admin", password="admin") is True
    for path in (
        "/admin/",
        "/admin/app/registeredmodel/",
        "/admin/app/adjustmentsession/",
        "/admin/app/adjustmentdraft/",
        "/admin/app/adjustmentcommit/",
        "/admin/app/auditevent/",
    ):
        resp = admin_client.get(path)
        assert resp.status_code == 200, f"Admin page {path} returned {resp.status_code}"
