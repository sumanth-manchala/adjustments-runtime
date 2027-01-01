from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any

import pyarrow as pa

from adjust_sdk.rules import AdjustmentRule
from adjust_sdk.schema import Persona, PersonaType, SchemaManifest, extract_schema_manifest


class AdjustmentModel(ABC):
    """Contract implemented by every model team's adjustment entrypoint.

    In Phase 1 this runs in-process inside InMemorySidecarEngine.
    In Phase 2 (OCP) the exact same class is served inside the team's
    model container behind a thin Arrow IPC / UDS wrapper.
    """

    model_id: str
    display_name: str
    description: str
    iceberg_table: str
    primary_metric: str
    version: str = "1.0.0"
    default_persona: PersonaType = Persona.RISK

    @abstractmethod
    def describe(self) -> pa.Schema:
        """Return the output Arrow Schema with field metadata annotations."""

    def manifest(self) -> SchemaManifest:
        return extract_schema_manifest(self.describe())

    def metric_bounds(self) -> dict[str, tuple[float | None, float | None]]:
        """Return economic (min_val, max_val) bounds declared in Arrow schema metadata."""
        manifest = self.manifest()
        return {
            col.name: (col.min_val, col.max_val)
            for col in manifest.columns.values()
            if col.min_val is not None or col.max_val is not None
        }

    @abstractmethod
    def evaluate(
        self,
        base_table: pa.Table,
        rules: list[AdjustmentRule],
        params: dict[str, Any] | None = None,
    ) -> pa.Table:
        """Apply rules to base_table and return an Arrow Table matching describe()."""
