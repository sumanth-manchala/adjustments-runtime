from __future__ import annotations

from typing import Any

import pyarrow as pa
from pyiceberg.catalog import Catalog, load_catalog
from pyiceberg.exceptions import NamespaceAlreadyExistsError, NoSuchTableError

from app.config import Settings


class IcebergCatalogClient:
    """Thin wrapper over PyIceberg SqlCatalog (PostgreSQL or SQLite) + S3/RustFS or local FS."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._catalog: Catalog | None = None

    @property
    def catalog(self) -> Catalog:
        if self._catalog is None:
            warehouse = self.settings.resolved_iceberg_warehouse
            props: dict[str, str] = {
                "type": "sql",
                "uri": self.settings.resolved_iceberg_catalog_uri,
                "warehouse": warehouse,
                "init_catalog_tables": "true",
            }
            if warehouse.startswith("s3://"):
                props.update({
                    "s3.endpoint": self.settings.s3_endpoint,
                    "s3.access-key-id": self.settings.s3_access_key,
                    "s3.secret-access-key": self.settings.s3_secret_key,
                    "s3.region": self.settings.s3_region,
                    "s3.path-style-access": "true" if self.settings.s3_path_style_access else "false",
                })
            self._catalog = load_catalog("ccar_sql", **props)
        return self._catalog

    def ensure_namespace(self, namespace: str) -> None:
        try:
            self.catalog.create_namespace(namespace)
        except NamespaceAlreadyExistsError:
            pass

    def table_exists(self, table_name: str) -> bool:
        try:
            self.catalog.load_table(table_name)
            return True
        except NoSuchTableError:
            return False

    def write_table_snapshots(
        self,
        table_name: str,
        snapshots: list[pa.Table],
        *,
        reset: bool = False,
    ) -> None:
        if not snapshots:
            return
        if reset and self.table_exists(table_name):
            self.catalog.drop_table(table_name)

        if not self.table_exists(table_name):
            tbl = self.catalog.create_table(table_name, schema=snapshots[0].schema)
            tbl.append(snapshots[0])
            for snap in snapshots[1:]:
                tbl.overwrite(snap)
        else:
            tbl = self.catalog.load_table(table_name)
            for snap in snapshots:
                tbl.overwrite(snap)

    def list_snapshots(self, table_name: str) -> list[dict[str, Any]]:
        if not self.table_exists(table_name):
            return []
        tbl = self.catalog.load_table(table_name)
        snaps: list[dict[str, Any]] = []
        for s in tbl.snapshots():
            summary_obj = s.summary
            op = summary_obj.operation.value if summary_obj and summary_obj.operation else "append"
            total_records = 0
            if summary_obj and summary_obj.additional_properties:
                raw_total = summary_obj.additional_properties.get("total-records", "0")
                try:
                    total_records = int(raw_total)
                except ValueError:
                    total_records = 0
            if op == "delete" and total_records == 0:
                # Skip intermediate empty delete snapshot emitted by PyIceberg overwrite()
                continue
            snaps.append({
                "snapshot_id": int(s.snapshot_id),
                "timestamp_ms": int(s.timestamp_ms),
                "operation": op,
                "row_count": total_records,
            })
        snaps.sort(key=lambda x: x["timestamp_ms"], reverse=True)
        return snaps

    def load_snapshot_arrow(self, table_name: str, snapshot_id: int | None = None) -> tuple[int, pa.Table]:
        tbl = self.catalog.load_table(table_name)
        if snapshot_id is None:
            current = tbl.current_snapshot()
            if current is None:
                raise ValueError(f"Iceberg table '{table_name}' has no snapshots")
            snapshot_id = int(current.snapshot_id)
        arrow_tbl = tbl.scan(snapshot_id=snapshot_id).to_arrow()
        return int(snapshot_id), arrow_tbl
