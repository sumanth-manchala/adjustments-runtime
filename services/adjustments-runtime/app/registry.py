from __future__ import annotations

import importlib
from typing import Any

from django.db.utils import OperationalError, ProgrammingError

from adjust_sdk import AdjustmentModel, Persona


BUILTIN_ENTRYPOINTS: list[tuple[str, str]] = [
    ("examples.retail_credit_model:RetailCreditModel", "registry.corp.bank/ccar/retail-credit-9q:2026.Q4"),
    ("examples.cre_loss_model:CreLossModel", "registry.corp.bank/ccar/cre-stress-9q:2026.Q4"),
    ("examples.ppnr_model:PpnrModel", "registry.corp.bank/ccar/ppnr-9q:2026.Q4"),
]


def load_model_from_entrypoint(entrypoint: str) -> AdjustmentModel:
    """Dynamically import and instantiate an AdjustmentModel from 'module.path:ClassName'."""
    if ":" not in entrypoint:
        raise ValueError(f"Invalid python_entrypoint '{entrypoint}': expected 'module.path:ClassName'")
    module_path, attr_name = entrypoint.split(":", 1)
    module = importlib.import_module(module_path)
    cls = getattr(module, attr_name)
    instance = cls()
    if not isinstance(instance, AdjustmentModel):
        raise TypeError(f"Entrypoint '{entrypoint}' did not return an AdjustmentModel instance")
    return instance


def seed_registered_models() -> int:
    """Ensure the built-in models are registered in the Django RegisteredModel table."""
    from app.models import RegisteredModel

    created_count = 0
    for entrypoint, ocp_image in BUILTIN_ENTRYPOINTS:
        m = load_model_from_entrypoint(entrypoint)
        _, created = RegisteredModel.objects.get_or_create(
            model_id=m.model_id,
            defaults={
                "display_name": m.display_name,
                "version": m.version,
                "description": m.description,
                "iceberg_table": m.iceberg_table,
                "primary_metric": m.primary_metric,
                "default_persona": Persona(str(getattr(m, "default_persona", Persona.RISK.value))).value,
                "python_entrypoint": entrypoint,
                "ocp_image": ocp_image,
                "is_active": True,
            },
        )
        if created:
            created_count += 1
    return created_count


class ModelRegistry:
    """DB-backed registry of available model adjustment entrypoints.

    Reads active `RegisteredModel` rows from Django ORM (managed in Django Admin) and
    caches instantiated `AdjustmentModel` objects keyed by `(model_id, python_entrypoint)`.
    """

    def __init__(self) -> None:
        self._cache: dict[tuple[str, str], AdjustmentModel] = {}

    def _instantiate(self, rec: Any) -> AdjustmentModel:
        key = (str(rec.model_id), str(rec.python_entrypoint))
        cached = self._cache.get(key)
        if cached is not None:
            return cached
        model = load_model_from_entrypoint(str(rec.python_entrypoint))
        # Apply DB metadata overrides from Django Admin (display_name, version, iceberg_table, etc.)
        model.model_id = str(rec.model_id)
        model.display_name = str(rec.display_name)
        model.version = str(rec.version)
        model.description = str(rec.description)
        model.iceberg_table = str(rec.iceberg_table)
        model.primary_metric = str(rec.primary_metric)
        model.default_persona = Persona(str(rec.default_persona))
        self._cache[key] = model
        return model

    def list_models(self) -> list[AdjustmentModel]:
        from app.models import RegisteredModel

        try:
            rows = list(RegisteredModel.objects.filter(is_active=True).order_by("model_id"))
        except (OperationalError, ProgrammingError):
            rows = []

        if not rows:
            return [load_model_from_entrypoint(ep) for ep, _ in BUILTIN_ENTRYPOINTS]
        return [self._instantiate(row) for row in rows]

    def get(self, model_id: str) -> AdjustmentModel | None:
        from app.models import RegisteredModel

        try:
            row = RegisteredModel.objects.filter(model_id=model_id, is_active=True).first()
            if row is not None:
                return self._instantiate(row)
            # If the table exists and has rows, respect inactive/missing status
            if RegisteredModel.objects.exists():
                return None
        except (OperationalError, ProgrammingError):
            pass

        for ep, _ in BUILTIN_ENTRYPOINTS:
            m = load_model_from_entrypoint(ep)
            if m.model_id == model_id:
                return m
        return None


def create_default_registry() -> ModelRegistry:
    return ModelRegistry()
