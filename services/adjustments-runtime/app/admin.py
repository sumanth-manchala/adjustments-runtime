from __future__ import annotations

from typing import Any

from django.contrib import admin
from django.http import HttpRequest

from app.models import (
    AdjustmentCommit,
    AdjustmentDraft,
    AdjustmentSession,
    AuditEvent,
    IcebergNamespaceProperty,
    IcebergTable,
    RegisteredModel,
)

admin.site.site_header = "CCAR Adjustments Platform Admin"
admin.site.site_title = "CCAR Adjustments Admin"
admin.site.index_title = "Metadata, Models & SR 11-7 Governance"


class ReadOnlyAdminMixin:
    def has_add_permission(self, request: HttpRequest) -> bool:
        return False

    def has_change_permission(self, request: HttpRequest, obj: Any = None) -> bool:
        return False

    def has_delete_permission(self, request: HttpRequest, obj: Any = None) -> bool:
        return False


@admin.register(RegisteredModel)
class RegisteredModelAdmin(admin.ModelAdmin):
    list_display = (
        "model_id",
        "display_name",
        "version",
        "default_persona",
        "primary_metric",
        "iceberg_table",
        "ocp_image",
        "cpu_limit",
        "memory_limit",
        "is_active",
        "updated_at",
    )
    list_filter = ("default_persona", "is_active")
    search_fields = ("model_id", "display_name", "iceberg_table", "python_entrypoint", "ocp_image")
    readonly_fields = ("created_at", "updated_at")
    fieldsets = (
        (
            "Model Identity",
            {
                "fields": (
                    "model_id",
                    "display_name",
                    "version",
                    "description",
                    "is_active",
                )
            },
        ),
        (
            "Forecast Schema & Persona",
            {
                "fields": (
                    "iceberg_table",
                    "primary_metric",
                    "default_persona",
                )
            },
        ),
        (
            "Runtime & Phase 2 OCP Deployment",
            {
                "fields": (
                    "python_entrypoint",
                    "ocp_image",
                    "cpu_limit",
                    "memory_limit",
                )
            },
        ),
        (
            "Timestamps",
            {
                "fields": ("created_at", "updated_at"),
                "classes": ("collapse",),
            },
        ),
    )


@admin.register(AdjustmentSession)
class AdjustmentSessionAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "model_id",
        "persona",
        "snapshot_id",
        "status",
        "row_count",
        "last_active_at",
    )
    list_filter = ("model_id", "persona", "status")
    search_fields = ("id", "model_id", "snapshot_id")
    readonly_fields = ("created_at",)


@admin.register(AdjustmentDraft)
class AdjustmentDraftAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "name",
        "model_id",
        "persona",
        "snapshot_id",
        "updated_by",
        "updated_at",
    )
    list_filter = ("model_id", "persona")
    search_fields = ("id", "name", "model_id", "updated_by", "notes")
    readonly_fields = ("created_at",)


@admin.register(AdjustmentCommit)
class AdjustmentCommitAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "name",
        "model_id",
        "persona",
        "snapshot_id",
        "created_by",
        "stack_hash",
        "created_at",
    )
    list_filter = ("model_id", "persona")
    search_fields = ("id", "name", "model_id", "created_by", "rationale", "stack_hash")
    readonly_fields = ("created_at",)


@admin.register(AuditEvent)
class AuditEventAdmin(ReadOnlyAdminMixin, admin.ModelAdmin):
    list_display = ("id", "event_type", "session_id", "actor", "created_at")
    list_filter = ("event_type",)
    search_fields = ("session_id", "actor", "event_type")
    readonly_fields = ("id", "session_id", "event_type", "actor", "payload", "created_at")


@admin.register(IcebergTable)
class IcebergTableAdmin(ReadOnlyAdminMixin, admin.ModelAdmin):
    list_display = ("catalog_name", "table_namespace", "table_name", "metadata_location")
    list_filter = ("catalog_name", "table_namespace")
    search_fields = ("table_namespace", "table_name", "metadata_location")


@admin.register(IcebergNamespaceProperty)
class IcebergNamespacePropertyAdmin(ReadOnlyAdminMixin, admin.ModelAdmin):
    list_display = ("catalog_name", "namespace", "property_key", "property_value")
    list_filter = ("catalog_name", "namespace")
    search_fields = ("namespace", "property_key", "property_value")
