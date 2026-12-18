"""M5 Shadow 算法对照包。

所有模块为内存纯函数（Shadow-only），镜像 packages/shared 的 TS 实现。
禁止任何 I/O 与写路径（07 文档铁律 / RULE-09）。
"""

from app.mastery import fsrs, mastery_ema, plan  # noqa: F401
