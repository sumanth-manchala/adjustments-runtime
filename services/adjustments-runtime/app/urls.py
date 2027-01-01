from __future__ import annotations

from django.contrib import admin
from django.urls import path

from app.api import views

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/health", views.health, name="api-health"),
    path("api/models", views.list_models, name="api-models"),
    path("api/models/<str:model_id>/drafts", views.list_model_drafts, name="api-model-drafts"),
    path("api/models/<str:model_id>/commits", views.list_model_commits, name="api-model-commits"),
    path("api/sessions", views.create_session, name="api-create-session"),
    path("api/sessions/<str:session_id>/status", views.get_session_status, name="api-session-status"),
    path("api/sessions/<str:session_id>/schema", views.get_session_schema, name="api-session-schema"),
    path("api/sessions/<str:session_id>/evaluate", views.evaluate_session, name="api-session-evaluate"),
    path("api/sessions/<str:session_id>/query", views.query_session_arrow, name="api-session-query"),
    path("api/sessions/<str:session_id>/attribution", views.attribution_waterfall, name="api-session-attribution"),
    path("api/sessions/<str:session_id>/commit", views.commit_adjustment_set, name="api-session-commit"),
    path("api/sessions/<str:session_id>/drafts", views.save_draft, name="api-session-drafts"),
    path("api/sessions/<str:session_id>/export-pack", views.export_audit_pack, name="api-session-export-pack"),
    path("api/drafts", views.list_all_drafts, name="api-all-drafts"),
    path("api/drafts/<str:draft_id>", views.delete_draft, name="api-delete-draft"),
    path("api/commits", views.list_all_commits, name="api-all-commits"),
]
