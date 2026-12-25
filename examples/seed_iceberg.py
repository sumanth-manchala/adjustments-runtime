from __future__ import annotations

import argparse
import sys
from pathlib import Path

# Ensure runtime package is importable when run via `python -m examples.seed_iceberg`
ROOT = Path(__file__).resolve().parent.parent
RUNTIME_DIR = ROOT / "services" / "adjustments-runtime"
if str(RUNTIME_DIR) not in sys.path:
    sys.path.insert(0, str(RUNTIME_DIR))

from app.config import get_settings
from app.iceberg.catalog import IcebergCatalogClient
from examples.cre_loss_model import generate_cre_base
from examples.ppnr_model import generate_ppnr_base
from examples.retail_credit_model import generate_retail_credit_base


def seed_all(reset: bool = False) -> None:
    settings = get_settings()
    client = IcebergCatalogClient(settings)
    print(f"Storage mode : {settings.storage_mode}")
    print(f"Catalog URI  : {settings.resolved_iceberg_catalog_uri}")
    print(f"Warehouse    : {settings.resolved_iceberg_warehouse}")

    client.ensure_namespace(settings.iceberg_namespace)

    # 1. Retail Credit Loss (2 snapshots: Q3 baseline & Q4 refreshed run)
    retail_table = f"{settings.iceberg_namespace}.retail_credit_base"
    if reset or not client.table_exists(retail_table):
        snap1 = generate_retail_credit_base(seed=42, scale=1.0, pd_shift=1.0)
        snap2 = generate_retail_credit_base(seed=42, scale=1.06, pd_shift=1.12)
        client.write_table_snapshots(retail_table, [snap1, snap2], reset=reset)
        print(f"Seeded {retail_table} ({snap1.num_rows} rows x 2 snapshots)")
    else:
        print(f"Table {retail_table} already exists (use --reset to recreate)")

    for s in client.list_snapshots(retail_table):
        print(f"  - snapshot_id={s['snapshot_id']} ts={s['timestamp_ms']} op={s['operation']} rows={s['row_count']}")

    # 2. Commercial Real Estate Stress (2 snapshots: Q3 baseline & Q4 refreshed run)
    cre_table = f"{settings.iceberg_namespace}.cre_stress_base"
    if reset or not client.table_exists(cre_table):
        c1 = generate_cre_base(seed=99, scale=1.0, noi_shift=1.0)
        c2 = generate_cre_base(seed=99, scale=1.04, noi_shift=1.18)
        client.write_table_snapshots(cre_table, [c1, c2], reset=reset)
        print(f"Seeded {cre_table} ({c1.num_rows} rows x 2 snapshots)")
    else:
        print(f"Table {cre_table} already exists (use --reset to recreate)")

    for s in client.list_snapshots(cre_table):
        print(f"  - snapshot_id={s['snapshot_id']} ts={s['timestamp_ms']} op={s['operation']} rows={s['row_count']}")

    # 3. PPNR — Pre-Provision Net Revenue (2 snapshots: Q3 baseline & Q4 refreshed run)
    ppnr_table = f"{settings.iceberg_namespace}.ppnr_base"
    if reset or not client.table_exists(ppnr_table):
        p1 = generate_ppnr_base(seed=77, scale=1.0, rate_shift=1.0)
        p2 = generate_ppnr_base(seed=77, scale=1.03, rate_shift=1.08)
        client.write_table_snapshots(ppnr_table, [p1, p2], reset=reset)
        print(f"Seeded {ppnr_table} ({p1.num_rows} rows x 2 snapshots)")
    else:
        print(f"Table {ppnr_table} already exists (use --reset to recreate)")

    for s in client.list_snapshots(ppnr_table):
        print(f"  - snapshot_id={s['snapshot_id']} ts={s['timestamp_ms']} op={s['operation']} rows={s['row_count']}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed local Iceberg tables for CCAR adjustments platform.")
    parser.add_argument("--reset", action="store_true", help="Drop and recreate tables with fresh snapshots.")
    args = parser.parse_args()
    seed_all(reset=args.reset)


if __name__ == "__main__":
    main()
