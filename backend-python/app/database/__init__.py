"""数据库层（SQLAlchemy 2.0 async + asyncpg）。

初始阶段策略（docs/migration/07_DATABASE_OWNERSHIP.md）：
- Python 服务对既有库只读；Prisma 是唯一 Schema 管理者（不引入 Alembic 管 Schema）。
- DATABASE_URL 未配置时本层保持 inactive，健康检查如实报告 unconfigured。
"""
