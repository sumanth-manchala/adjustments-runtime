from __future__ import annotations

from typing import Any

from rest_framework import serializers

from adjust_sdk import AdjustmentRule, Persona


class AdjustmentRuleSerializer(serializers.Serializer):
    id = serializers.CharField(max_length=128)
    name = serializers.CharField(max_length=256)
    enabled = serializers.BooleanField(default=True)
    filters = serializers.DictField(
        child=serializers.ListField(child=serializers.JSONField()),
        default=dict,
        required=False,
    )
    target_metric = serializers.CharField(max_length=128)
    operation = serializers.ChoiceField(choices=["multiply", "add", "override"])
    value = serializers.FloatField()
    allocation = serializers.ChoiceField(
        choices=["direct", "pro_rata", "equal", "weight_col"],
        default="direct",
        required=False,
    )
    weight_col = serializers.CharField(
        allow_null=True,
        allow_blank=True,
        required=False,
        default=None,
    )
    locked_scopes = serializers.ListField(
        child=serializers.DictField(
            child=serializers.ListField(child=serializers.JSONField()),
        ),
        default=list,
        required=False,
    )
    rationale = serializers.CharField(allow_blank=True, default="", required=False)


def dicts_to_sdk_rules(raw_rules: list[dict[str, Any]]) -> list[AdjustmentRule]:
    """Convert validated DRF rule dicts into adjust_sdk.AdjustmentRule instances."""
    return [AdjustmentRule(**r) for r in raw_rules]


class SnapshotInfoSerializer(serializers.Serializer):
    snapshot_id = serializers.CharField()
    timestamp_ms = serializers.IntegerField()
    operation = serializers.CharField()
    row_count = serializers.IntegerField()


class ModelInfoSerializer(serializers.Serializer):
    model_id = serializers.CharField()
    display_name = serializers.CharField()
    description = serializers.CharField(allow_blank=True)
    iceberg_table = serializers.CharField()
    primary_metric = serializers.CharField()
    version = serializers.CharField()
    default_persona = serializers.ChoiceField(choices=[p.value for p in Persona], default=Persona.RISK.value)
    snapshots = SnapshotInfoSerializer(many=True, default=list)


class CreateSessionSerializer(serializers.Serializer):
    model_id = serializers.CharField(max_length=128)
    snapshot_id = serializers.CharField(allow_null=True, allow_blank=True, required=False, default=None)
    persona = serializers.ChoiceField(
        choices=[p.value for p in Persona],
        allow_null=True,
        required=False,
        default=None,
    )


class SessionResponseSerializer(serializers.Serializer):
    session_id = serializers.CharField()
    model_id = serializers.CharField()
    snapshot_id = serializers.CharField()
    persona = serializers.ChoiceField(choices=[p.value for p in Persona], default=Persona.RISK.value)
    status = serializers.CharField()
    status_detail = serializers.CharField()
    row_count = serializers.IntegerField(default=0)
    error = serializers.CharField(allow_null=True, required=False, default=None)


class SchemaResponseSerializer(serializers.Serializer):
    session_id = serializers.CharField()
    model_id = serializers.CharField()
    snapshot_id = serializers.CharField()
    primary_metric = serializers.CharField()
    manifest = serializers.DictField()
    dimension_values = serializers.DictField(child=serializers.ListField(child=serializers.JSONField()))


class EvaluateRequestSerializer(serializers.Serializer):
    rules = AdjustmentRuleSerializer(many=True, default=list, required=False)
    params = serializers.DictField(default=dict, required=False)


class EvaluateResponseSerializer(serializers.Serializer):
    session_id = serializers.CharField()
    stack_hash = serializers.CharField()
    elapsed_ms = serializers.FloatField()
    cache_hit = serializers.BooleanField()
    row_count = serializers.IntegerField()


class QueryRequestSerializer(serializers.Serializer):
    stack_hash = serializers.CharField(allow_null=True, allow_blank=True, required=False, default=None)
    rules = AdjustmentRuleSerializer(many=True, allow_null=True, required=False, default=None)
    group_by = serializers.ListField(child=serializers.CharField(), default=list, required=False)
    filters = serializers.DictField(
        child=serializers.ListField(child=serializers.JSONField()),
        default=dict,
        required=False,
    )
    metrics = serializers.ListField(
        child=serializers.CharField(),
        allow_null=True,
        required=False,
        default=None,
    )


class AttributionRequestSerializer(serializers.Serializer):
    rules = AdjustmentRuleSerializer(many=True, default=list, required=False)
    target_metric = serializers.CharField(max_length=128)
    filters = serializers.DictField(
        child=serializers.ListField(child=serializers.JSONField()),
        default=dict,
        required=False,
    )


class AttributionStepSerializer(serializers.Serializer):
    label = serializers.CharField()
    rule_id = serializers.CharField(allow_null=True, required=False, default=None)
    type = serializers.CharField()
    value = serializers.FloatField()
    delta = serializers.FloatField()


class AttributionResponseSerializer(serializers.Serializer):
    session_id = serializers.CharField()
    target_metric = serializers.CharField()
    steps = AttributionStepSerializer(many=True)


class CommitRequestSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200)
    rationale = serializers.CharField(allow_blank=True, default="", required=False)
    created_by = serializers.CharField(max_length=128, default="modeler", required=False)
    persona = serializers.ChoiceField(
        choices=[p.value for p in Persona],
        allow_null=True,
        required=False,
        default=None,
    )
    governance_metadata = serializers.DictField(default=dict, required=False)
    rules = AdjustmentRuleSerializer(many=True, default=list, required=False)
    target_metric = serializers.CharField(allow_null=True, allow_blank=True, required=False, default=None)
    filters = serializers.DictField(
        child=serializers.ListField(child=serializers.JSONField()),
        default=dict,
        required=False,
    )


class SaveDraftRequestSerializer(serializers.Serializer):
    draft_id = serializers.CharField(allow_null=True, allow_blank=True, required=False, default=None)
    name = serializers.CharField(max_length=200)
    notes = serializers.CharField(allow_blank=True, default="", required=False)
    updated_by = serializers.CharField(max_length=128, default="modeler", required=False)
    persona = serializers.ChoiceField(
        choices=[p.value for p in Persona],
        allow_null=True,
        required=False,
        default=None,
    )
    governance_metadata = serializers.DictField(default=dict, required=False)
    rules = AdjustmentRuleSerializer(many=True, default=list, required=False)
    target_metric = serializers.CharField(allow_null=True, allow_blank=True, required=False, default=None)
    filters = serializers.DictField(
        child=serializers.ListField(child=serializers.JSONField()),
        default=dict,
        required=False,
    )


class DraftResponseSerializer(serializers.Serializer):
    id = serializers.CharField()
    session_id = serializers.CharField()
    model_id = serializers.CharField()
    snapshot_id = serializers.CharField()
    persona = serializers.ChoiceField(choices=[p.value for p in Persona], default=Persona.RISK.value)
    name = serializers.CharField()
    notes = serializers.CharField(allow_blank=True)
    updated_by = serializers.CharField()
    stack_hash = serializers.CharField()
    rules = AdjustmentRuleSerializer(many=True)
    summary = serializers.DictField()
    governance_metadata = serializers.DictField(default=dict)
    created_at = serializers.DateTimeField()
    updated_at = serializers.DateTimeField()


class CommitResponseSerializer(serializers.Serializer):
    id = serializers.CharField()
    session_id = serializers.CharField()
    model_id = serializers.CharField()
    snapshot_id = serializers.CharField()
    persona = serializers.ChoiceField(choices=[p.value for p in Persona], default=Persona.RISK.value)
    name = serializers.CharField()
    rationale = serializers.CharField(allow_blank=True)
    created_by = serializers.CharField()
    stack_hash = serializers.CharField()
    rules = AdjustmentRuleSerializer(many=True)
    summary = serializers.DictField()
    governance_metadata = serializers.DictField(default=dict)
    created_at = serializers.DateTimeField()


class ExportPackRequestSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200, default="Sandbox Audit Pack", required=False)
    rationale = serializers.CharField(allow_blank=True, default="", required=False)
    created_by = serializers.CharField(max_length=128, default="modeler", required=False)
    persona = serializers.ChoiceField(
        choices=[p.value for p in Persona],
        allow_null=True,
        required=False,
        default=None,
    )
    governance_metadata = serializers.DictField(default=dict, required=False)
    rules = AdjustmentRuleSerializer(many=True, default=list, required=False)
    target_metric = serializers.CharField(allow_null=True, allow_blank=True, required=False, default=None)
    group_by = serializers.ListField(child=serializers.CharField(), default=list, required=False)
    time_axis = serializers.CharField(allow_null=True, allow_blank=True, required=False, default=None)
    filters = serializers.DictField(
        child=serializers.ListField(child=serializers.JSONField()),
        default=dict,
        required=False,
    )
