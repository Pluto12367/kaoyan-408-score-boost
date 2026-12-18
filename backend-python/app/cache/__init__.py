"""缓存层（Redis，预留）。

事实：当前 NestJS API 未实际使用 Redis（仅 operations/startup-validation.ts 提及）。
Python 服务把 Redis 列为可选依赖：未配置 = unconfigured，不伪造。
数据生命周期约定将在 docs/migration/07_DATABASE_OWNERSHIP.md 中明确。
"""
