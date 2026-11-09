"""健康检查契约模型（camelCase 输出，与响应信封对齐）。"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class ServiceInfo(CamelModel):
    service: str
    environment: str
    version: str
    python_version: str


class FeatureFlags(CamelModel):
    """只暴露布尔型配置状态，绝不暴露连接串 / 密钥。"""

    database_configured: bool
    redis_configured: bool
    ai_configured: bool
    service_auth_configured: bool
