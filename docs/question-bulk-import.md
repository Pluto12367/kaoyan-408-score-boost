# 题库批量导入说明

教师或管理员可在教师端的「题库批量导入」面板粘贴 CSV 或 JSON，一次导入最多 200 道题。系统会先逐行校验，再导入有效题目；无效行会返回行号、字段和错误原因，不会阻塞其他有效题目。

## CSV 字段

字段顺序建议使用：

```csv
stem,options,answer,analysis,knowledgePointIds,difficulty,type,source,year,expectedTimeSec
```

- `options` 使用 `|` 分隔选项。
- `knowledgePointIds` 使用 `|` 分隔知识点 ID。
- `difficulty` 仅支持：`基础`、`中等`、`困难`。
- `type` 仅支持：`选择题`、`综合题`、`判断题`。
- `year` 可选，范围为 1980 到 2100。
- `expectedTimeSec` 可选，范围为 10 到 7200 秒。

## JSON 格式

```json
{
  "questions": [
    {
      "stem": "Cache 命中率如何计算?",
      "options": ["A.命中次数/总次数", "B.总次数/命中次数"],
      "answer": "A",
      "analysis": "命中次数除以总访问次数。",
      "knowledgePointIds": ["co-cache"],
      "difficulty": "中等",
      "type": "选择题",
      "source": "批量导入样例",
      "year": 2026,
      "expectedTimeSec": 90
    }
  ]
}
```

## 校验规则

- 题干、答案、解析、来源不能为空。
- 每道题至少绑定一个已存在的知识点。
- 选择题至少需要两个选项。
- 单次导入最多 200 道题。
- 导入后题目会进入审核队列，便于管理员复查题干、答案、解析和知识点绑定质量。
