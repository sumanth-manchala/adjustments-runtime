from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any, ClassVar

from django.db import models
from django.utils import timezone


class PersonaChoices(models.TextChoices):
    RISK = "risk", "Risk Modeller"
    FINANCE = "finance", "Finance Modeller"


class RegisteredModel(models.Model):
    """DB-backed catalog of registered CCAR adjustment models.

    Managed via Django Admin. In Phase 2 (OCP), `ocp_image` and `python_entrypoint`
    drive the isolated sidecar pod spawned per `(model_id, snapshot_id)`.
    """

    objects: ClassVar[Any] = models.Manager()

    if TYPE_CHECKING:
        model_id: str
        display_name: str
        version: str
        description: str
        iceberg_table: str
        primary_metric: str
        default_persona: str
        python_entrypoint: str
        ocp_image: str
        cpu_limit: str
        memory_limit: str
        is_active: bool
        created_at: datetime
        updated_at: datetime
    else:
        model_id = models.CharField(max_length=128, primary_key=True)
        display_name = models.CharField(max_length=200)
        version = models.CharField(max_length=64, default="1.0.0")
        description = models.TextField(blank=True, default="")
        iceberg_table = models.CharField(max_length=256)
        primary_metric = models.CharField(max_length=128)
        default_persona = models.CharField(
            max_length=32,
            choices=PersonaChoices.choices,
            default=PersonaChoices.RISK,
        )
        python_entrypoint = models.CharField(
            max_length=256,
            help_text="Python import path in 'module.path:ClassName' format.",
        )
        ocp_image = models.CharField(
            max_length=256,
            blank=True,
            default="",
            help_text="Optional Phase 2 OCP container image digest/tag for this model.",
        )
        cpu_limit = models.CharField(
            max_length=32,
            blank=True,
            default="2",
            help_text="Per-model OCP worker CPU limit (e.g. '2', '4000m'). Blank falls back to OCP_WORKER_CPU_LIMIT.",
        )
        memory_limit = models.CharField(
            max_length=32,
            blank=True,
            default="4Gi",
            help_text="Per-model OCP worker memory limit (e.g. '4Gi', '8Gi'). Blank falls back to OCP_WORKER_MEMORY_LIMIT.",
        )
        is_active = models.BooleanField(default=True, db_index=True)
        created_at = models.DateTimeField(default=timezone.now)
        updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "platform_registered_models"
        ordering = ["model_id"]
        verbose_name = "Registered Model"
        verbose_name_plural = "Registered Models"

    def __str__(self) -> str:
        return f"{self.display_name} ({self.model_id} v{self.version})"


class AdjustmentSession(models.Model):
    objects: ClassVar[Any] = models.Manager()

    if TYPE_CHECKING:
        id: str
        model_id: str
        snapshot_id: int
        persona: str
        status: str
        status_detail: str
        row_count: int
        created_at: datetime
        last_active_at: datetime
    else:
        id = models.CharField(max_length=64, primary_key=True)
        model_id = models.CharField(max_length=128, db_index=True)
        snapshot_id = models.BigIntegerField(db_index=True)
        persona = models.CharField(
            max_length=32,
            choices=PersonaChoices.choices,
            default=PersonaChoices.RISK,
        )
        status = models.CharField(max_length=32, default="STARTING")
        status_detail = models.CharField(max_length=256, default="Initializing worker session")
        row_count = models.IntegerField(default=0)
        created_at = models.DateTimeField(default=timezone.now)
        last_active_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "platform_sessions"
        ordering = ["-last_active_at"]
        verbose_name = "Adjustment Session"
        verbose_name_plural = "Adjustment Sessions"

    def __str__(self) -> str:
        return f"{self.id} ({self.model_id} · {self.persona})"


class AdjustmentCommit(models.Model):
    objects: ClassVar[Any] = models.Manager()

    if TYPE_CHECKING:
        id: str
        session_id: str
        model_id: str
        snapshot_id: int
        persona: str
        name: str
        rationale: str
        created_by: str
        rules: list[dict[str, Any]]
        stack_hash: str
        summary: dict[str, Any]
        governance_metadata: dict[str, Any]
        created_at: datetime
    else:
        id = models.CharField(max_length=64, primary_key=True)
        session_id = models.CharField(max_length=64, db_index=True)
        model_id = models.CharField(max_length=128, db_index=True)
        snapshot_id = models.BigIntegerField(db_index=True)
        persona = models.CharField(
            max_length=32,
            choices=PersonaChoices.choices,
            default=PersonaChoices.RISK,
        )
        name = models.CharField(max_length=200)
        rationale = models.TextField(blank=True, default="")
        created_by = models.CharField(max_length=128, default="modeler")
        rules = models.JSONField(default=list)
        stack_hash = models.CharField(max_length=64, db_index=True)
        summary = models.JSONField(default=dict)
        governance_metadata = models.JSONField(default=dict)
        created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "platform_commits"
        ordering = ["-created_at"]
        verbose_name = "Published Commit"
        verbose_name_plural = "Published Commits"

    def __str__(self) -> str:
        return f"{self.name} ({self.model_id})"


class AdjustmentDraft(models.Model):
    objects: ClassVar[Any] = models.Manager()

    if TYPE_CHECKING:
        id: str
        session_id: str
        model_id: str
        snapshot_id: int
        persona: str
        name: str
        notes: str
        updated_by: str
        rules: list[dict[str, Any]]
        stack_hash: str
        summary: dict[str, Any]
        governance_metadata: dict[str, Any]
        created_at: datetime
        updated_at: datetime
    else:
        id = models.CharField(max_length=64, primary_key=True)
        session_id = models.CharField(max_length=64, db_index=True)
        model_id = models.CharField(max_length=128, db_index=True)
        snapshot_id = models.BigIntegerField(db_index=True)
        persona = models.CharField(
            max_length=32,
            choices=PersonaChoices.choices,
            default=PersonaChoices.RISK,
        )
        name = models.CharField(max_length=200)
        notes = models.TextField(blank=True, default="")
        updated_by = models.CharField(max_length=128, default="modeler")
        rules = models.JSONField(default=list)
        stack_hash = models.CharField(max_length=64, db_index=True)
        summary = models.JSONField(default=dict)
        governance_metadata = models.JSONField(default=dict)
        created_at = models.DateTimeField(default=timezone.now)
        updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "platform_drafts"
        ordering = ["-updated_at"]
        verbose_name = "Adjustment Draft"
        verbose_name_plural = "Adjustment Drafts"

    def __str__(self) -> str:
        return f"{self.name} ({self.model_id})"


class AuditEvent(models.Model):
    objects: ClassVar[Any] = models.Manager()

    if TYPE_CHECKING:
        id: int
        session_id: str
        event_type: str
        actor: str
        payload: dict[str, Any]
        created_at: datetime
    else:
        id = models.AutoField(primary_key=True)
        session_id = models.CharField(max_length=64, db_index=True)
        event_type = models.CharField(max_length=64, db_index=True)
        actor = models.CharField(max_length=128, default="modeler")
        payload = models.JSONField(default=dict)
        created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "platform_audit_events"
        ordering = ["-created_at"]
        verbose_name = "SR 11-7 Audit Event"
        verbose_name_plural = "SR 11-7 Audit Events"

    def __str__(self) -> str:
        return f"{self.event_type} ({self.session_id})"


class IcebergTable(models.Model):
    """Read-only view of PyIceberg SqlCatalog's `iceberg_tables` table."""

    objects: ClassVar[Any] = models.Manager()

    if TYPE_CHECKING:
        catalog_name: str
        table_namespace: str
        table_name: str
        metadata_location: str | None
        previous_metadata_location: str | None
    else:
        catalog_name = models.CharField(max_length=255)
        table_namespace = models.CharField(max_length=255)
        table_name = models.CharField(max_length=255, primary_key=True)
        metadata_location = models.CharField(max_length=1000, null=True, blank=True)
        previous_metadata_location = models.CharField(max_length=1000, null=True, blank=True)

    class Meta:
        managed = False
        db_table = "iceberg_tables"
        verbose_name = "Iceberg Catalog Table"
        verbose_name_plural = "Iceberg Catalog Tables"

    def __str__(self) -> str:
        return f"{self.table_namespace}.{self.table_name}"


class IcebergNamespaceProperty(models.Model):
    """Read-only view of PyIceberg SqlCatalog's `iceberg_namespace_properties` table."""

    objects: ClassVar[Any] = models.Manager()

    if TYPE_CHECKING:
        catalog_name: str
        namespace: str
        property_key: str
        property_value: str | None
    else:
        catalog_name = models.CharField(max_length=255)
        namespace = models.CharField(max_length=255, primary_key=True)
        property_key = models.CharField(max_length=255)
        property_value = models.CharField(max_length=1000, null=True, blank=True)

    class Meta:
        managed = False
        db_table = "iceberg_namespace_properties"
        verbose_name = "Iceberg Namespace Property"
        verbose_name_plural = "Iceberg Namespace Properties"

    def __str__(self) -> str:
        return f"{self.namespace}: {self.property_key}"
