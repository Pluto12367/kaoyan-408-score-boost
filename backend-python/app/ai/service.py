"""provider 工厂：按配置显式选择；未配置返回 None（端点层负责 503）。"""

from __future__ import annotations

from app.ai.base import ModelProvider
from app.ai.deepseek import DeepSeekProvider
from app.ai.mock import MockProvider
from app.core.config import Settings


def build_model_service(settings: Settings) -> ModelProvider | None:
    if settings.ai_provider == "mock":
        return MockProvider(model=settings.ai_model or "mock-model")
    if settings.ai_configured:
        return DeepSeekProvider(
            base_url=settings.ai_api_base or "https://api.deepseek.com",
            api_key=settings.ai_api_key or "",
            model=settings.ai_model or "deepseek-chat",
            timeout_seconds=settings.ai_timeout_seconds,
            max_retries=settings.ai_max_retries,
            backoff_seconds=settings.ai_retry_backoff_seconds,
            price_prompt_per_m=settings.ai_price_prompt_per_m,
            price_completion_per_m=settings.ai_price_completion_per_m,
        )
    return None
