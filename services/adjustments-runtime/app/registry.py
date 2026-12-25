from __future__ import annotations

from examples.cre_loss_model import CreLossModel
from examples.ppnr_model import PpnrModel
from examples.retail_credit_model import RetailCreditModel

from adjust_sdk import AdjustmentModel


class ModelRegistry:
    """Registry of available model adjustment entrypoints.

    In Phase 2 (OCP), entries also carry `image_digest`, `resource_profile`,
    and entrypoint args used by OcpPodWorker to spawn isolated worker pods.
    """

    def __init__(self, models: list[AdjustmentModel]) -> None:
        self._models: dict[str, AdjustmentModel] = {m.model_id: m for m in models}

    def list_models(self) -> list[AdjustmentModel]:
        return list(self._models.values())

    def get(self, model_id: str) -> AdjustmentModel | None:
        return self._models.get(model_id)


def create_default_registry() -> ModelRegistry:
    return ModelRegistry([
        RetailCreditModel(),
        CreLossModel(),
        PpnrModel(),
    ])
