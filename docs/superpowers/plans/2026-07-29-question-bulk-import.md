# Question Bulk Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build teacher/admin CSV and JSON bulk import for curated 408 questions with row-level validation, PostgreSQL persistence, review queue integration, and a compact teacher workspace UI.

**Architecture:** Add an isolated import parser/validator under the API questions module, then expose `POST /teacher/questions/import` through the existing teacher/admin guarded controller. Reuse the existing single-question persistence path by extracting a shared `createQuestionFromValidatedInput()` method, so imported rows and manually created rows produce the same `Question` records and review items. Add a small frontend API function and teacher panel state in `App.tsx`, rendering a paste-based import panel inside `TeacherWorkspace`.

**Tech Stack:** NestJS 10, TypeScript, Prisma 5, PostgreSQL, React 18, Vite 5, Node.js native test runner, existing npm workspaces.

## Global Constraints

- The backend accepts CSV text and JSON array payloads only; no Excel parsing and no server-side file storage.
- Only `teacher` and `admin` roles may import questions.
- A single request may contain at most 200 rows.
- Invalid rows are not imported; valid rows are imported and invalid rows are reported with row numbers.
- `knowledgePointIds` must contain at least one id and every id must exist in the active knowledge point catalog.
- `difficulty` must be one of `基础`, `中等`, `困难`.
- `type` must be one of `选择题`, `综合题`, `判断题`.
- `选择题` must have at least two non-empty options.
- `year`, when supplied, must be an integer between 1980 and 2100.
- `expectedTimeSec`, when supplied, must be an integer between 10 and 7200.
- Imported valid questions create pending review queue items, matching existing single-question creation behavior.
- Preserve existing static demo behavior; do not require file upload, new dependencies, or a database migration.

---

## File Structure

- Create `apps/api/src/questions/question-import.ts`: CSV parser, JSON normalizer, row validator, and result types. It must not depend on NestJS decorators or Prisma.
- Modify `apps/api/src/questions/questions.service.ts`: expose knowledge point existence checks, shared question creation, and `importQuestions()`.
- Modify `apps/api/src/questions/questions.controller.ts`: add `POST /teacher/questions/import` under the existing teacher/admin guarded controller.
- Modify `apps/web/src/api/types.ts`: add request/result types for bulk import.
- Modify `apps/web/src/api/endpoints/teacher.ts`: add `importTeacherQuestions()`.
- Modify `apps/web/src/features/teacher/TeacherWorkspace.tsx`: render format selector, paste area, sample button, import button, result summary, and row-level errors.
- Modify `apps/web/src/App.tsx`: own import panel state and wire handlers to `TeacherWorkspace`.
- Modify `test/appLogic.test.js` or create `test/question-import.test.js`: unit tests for parsing and validation.
- Modify `scripts/integration-postgres.mjs`: add a PostgreSQL-backed API verification for import persistence and review queue visibility.

---

### Task 1: Backend Parser And Row Validation

**Files:**
- Create: `apps/api/src/questions/question-import.ts`
- Test: `test/question-import.test.js`

**Interfaces:**
- Produces:
  - `export type QuestionImportFormat = 'csv' | 'json'`
  - `export interface QuestionImportError { rowNumber: number; field?: string; message: string }`
  - `export interface QuestionImportJsonRow { stem?: unknown; options?: unknown; answer?: unknown; analysis?: unknown; knowledgePointIds?: unknown; difficulty?: unknown; type?: unknown; source?: unknown; year?: unknown; expectedTimeSec?: unknown }`
  - `export interface NormalizedQuestionImportRow extends CreateQuestionDto { rowNumber: number }`
  - `export function parseQuestionImportRequest(input: unknown): { rows: NormalizedQuestionImportRow[]; errors: QuestionImportError[] }`
  - `export function validateQuestionImportRows(rows: NormalizedQuestionImportRow[], knowledgePointExists: (id: string) => boolean): { validRows: NormalizedQuestionImportRow[]; errors: QuestionImportError[] }`

- [ ] **Step 1: Write failing parser tests**

Create `test/question-import.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseQuestionImportRequest,
  validateQuestionImportRows,
} from '../apps/api/src/questions/question-import.js';

test('parses CSV import rows with quoted commas and pipe-separated lists', () => {
  const csv = [
    'stem,options,answer,analysis,knowledgePointIds,difficulty,type,source,year,expectedTimeSec',
    '"Cache 命中率,如何计算","A.命中次数/总次数|B.总次数/命中次数","A","按命中次数除以访问总次数","co-cache|ds-tree","中等","选择题","真题改编",2024,100',
  ].join('\n');

  const result = parseQuestionImportRequest({ format: 'csv', content: csv });

  assert.equal(result.errors.length, 0);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].rowNumber, 2);
  assert.equal(result.rows[0].stem, 'Cache 命中率,如何计算');
  assert.deepEqual(result.rows[0].options, ['A.命中次数/总次数', 'B.总次数/命中次数']);
  assert.deepEqual(result.rows[0].knowledgePointIds, ['co-cache', 'ds-tree']);
  assert.equal(result.rows[0].year, 2024);
  assert.equal(result.rows[0].expectedTimeSec, 100);
});

test('normalizes JSON import rows', () => {
  const result = parseQuestionImportRequest({
    format: 'json',
    questions: [{
      stem: '进程同步考点',
      options: ['A.互斥', 'B.共享'],
      answer: 'A',
      analysis: '互斥用于临界区保护',
      knowledgePointIds: ['os-sync'],
      difficulty: '基础',
      type: '选择题',
      source: '自编题',
      year: '2026',
      expectedTimeSec: '80',
    }],
  });

  assert.equal(result.errors.length, 0);
  assert.equal(result.rows[0].rowNumber, 1);
  assert.equal(result.rows[0].year, 2026);
  assert.equal(result.rows[0].expectedTimeSec, 80);
});

test('validates import rows and reports field-level errors', () => {
  const parsed = parseQuestionImportRequest({
    format: 'json',
    questions: [{
      stem: '',
      options: ['A'],
      answer: 'A',
      analysis: '解析',
      knowledgePointIds: ['missing-point'],
      difficulty: '很难',
      type: '选择题',
      source: '自编题',
      year: 1979,
      expectedTimeSec: 3,
    }],
  });

  const checked = validateQuestionImportRows(parsed.rows, (id) => id === 'co-cache');

  assert.equal(checked.validRows.length, 0);
  assert.match(checked.errors.map((item) => item.message).join('\n'), /题干不能为空/);
  assert.match(checked.errors.map((item) => item.message).join('\n'), /知识点不存在/);
  assert.match(checked.errors.map((item) => item.message).join('\n'), /难度必须是/);
  assert.match(checked.errors.map((item) => item.message).join('\n'), /年份必须在 1980 到 2100 之间/);
});

test('rejects more than 200 import rows before row validation', () => {
  const questions = Array.from({ length: 201 }, (_, index) => ({
    stem: `题干 ${index}`,
    options: ['A.对', 'B.错'],
    answer: 'A',
    analysis: '解析',
    knowledgePointIds: ['co-cache'],
    difficulty: '基础',
    type: '选择题',
    source: '自编题',
  }));

  const result = parseQuestionImportRequest({ format: 'json', questions });

  assert.equal(result.rows.length, 0);
  assert.equal(result.errors[0].rowNumber, 0);
  assert.match(result.errors[0].message, /最多导入 200 道/);
});
```

- [ ] **Step 2: Run parser tests and verify RED**

Run:

```bash
npm test -- test/question-import.test.js
```

Expected: FAIL because `apps/api/src/questions/question-import.js` cannot be imported or exported functions are missing.

- [ ] **Step 3: Implement `question-import.ts`**

Create `apps/api/src/questions/question-import.ts` with:

```ts
import type { CreateQuestionDto } from './dto/create-question.dto';

export type QuestionImportFormat = 'csv' | 'json';

export interface QuestionImportError {
  rowNumber: number;
  field?: string;
  message: string;
}

export interface QuestionImportJsonRow {
  stem?: unknown;
  options?: unknown;
  answer?: unknown;
  analysis?: unknown;
  knowledgePointIds?: unknown;
  difficulty?: unknown;
  type?: unknown;
  source?: unknown;
  year?: unknown;
  expectedTimeSec?: unknown;
}

export interface NormalizedQuestionImportRow extends CreateQuestionDto {
  rowNumber: number;
}

const importLimit = 200;
const requiredHeaders = ['stem', 'answer', 'analysis', 'knowledgePointIds', 'difficulty', 'type', 'source'];
const allowedDifficulties = new Set(['基础', '中等', '困难']);
const allowedTypes = new Set(['选择题', '综合题', '判断题']);

export function parseQuestionImportRequest(input: unknown) {
  const payload = input as { format?: unknown; content?: unknown; questions?: unknown };
  if (payload?.format === 'csv') {
    return parseCsvImport(typeof payload.content === 'string' ? payload.content : '');
  }
  if (payload?.format === 'json') {
    return parseJsonImport(payload.questions);
  }
  return {
    rows: [],
    errors: [{ rowNumber: 0, field: 'format', message: '导入格式必须是 csv 或 json' }],
  };
}

export function validateQuestionImportRows(
  rows: NormalizedQuestionImportRow[],
  knowledgePointExists: (id: string) => boolean,
) {
  const validRows: NormalizedQuestionImportRow[] = [];
  const errors: QuestionImportError[] = [];

  for (const row of rows) {
    const rowErrors = validateOneRow(row, knowledgePointExists);
    if (rowErrors.length) {
      errors.push(...rowErrors);
    } else {
      validRows.push(row);
    }
  }

  return { validRows, errors };
}

function parseCsvImport(content: string) {
  const trimmed = content.trim();
  if (!trimmed) {
    return { rows: [], errors: [{ rowNumber: 0, field: 'content', message: '导入内容不能为空' }] };
  }

  const records = parseCsvRecords(trimmed);
  if (records.length < 2) {
    return { rows: [], errors: [{ rowNumber: 0, field: 'content', message: 'CSV 至少需要表头和一行数据' }] };
  }

  const headers = records[0].map((item) => item.trim());
  const missingHeader = requiredHeaders.find((header) => !headers.includes(header));
  if (missingHeader) {
    return { rows: [], errors: [{ rowNumber: 1, field: missingHeader, message: `CSV 缺少必填表头 ${missingHeader}` }] };
  }

  const dataRecords = records.slice(1).filter((record) => record.some((cell) => cell.trim()));
  if (dataRecords.length > importLimit) {
    return { rows: [], errors: [{ rowNumber: 0, message: `单次最多导入 ${importLimit} 道题` }] };
  }

  const rows = dataRecords.map((record, index) => {
    const raw: Record<string, string> = {};
    headers.forEach((header, cellIndex) => {
      raw[header] = record[cellIndex] ?? '';
    });
    return normalizeRow(raw, index + 2);
  });

  return { rows, errors: [] };
}

function parseJsonImport(questions: unknown) {
  if (!Array.isArray(questions)) {
    return { rows: [], errors: [{ rowNumber: 0, field: 'questions', message: 'JSON 导入内容必须是题目数组' }] };
  }
  if (questions.length > importLimit) {
    return { rows: [], errors: [{ rowNumber: 0, message: `单次最多导入 ${importLimit} 道题` }] };
  }
  return {
    rows: questions.map((row, index) => normalizeRow(row as QuestionImportJsonRow, index + 1)),
    errors: [],
  };
}

function normalizeRow(row: QuestionImportJsonRow | Record<string, string>, rowNumber: number): NormalizedQuestionImportRow {
  return {
    rowNumber,
    stem: stringValue(row.stem),
    options: listValue(row.options),
    answer: stringValue(row.answer),
    analysis: stringValue(row.analysis),
    knowledgePointIds: listValue(row.knowledgePointIds),
    difficulty: stringValue(row.difficulty),
    type: stringValue(row.type),
    source: stringValue(row.source),
    year: optionalInteger(row.year),
    expectedTimeSec: optionalInteger(row.expectedTimeSec),
  };
}

function validateOneRow(row: NormalizedQuestionImportRow, knowledgePointExists: (id: string) => boolean) {
  const errors: QuestionImportError[] = [];
  if (!row.stem) errors.push({ rowNumber: row.rowNumber, field: 'stem', message: '题干不能为空' });
  if (!row.answer) errors.push({ rowNumber: row.rowNumber, field: 'answer', message: '答案不能为空' });
  if (!row.analysis) errors.push({ rowNumber: row.rowNumber, field: 'analysis', message: '解析不能为空' });
  if (!row.source) errors.push({ rowNumber: row.rowNumber, field: 'source', message: '来源不能为空' });
  if (!row.knowledgePointIds.length) {
    errors.push({ rowNumber: row.rowNumber, field: 'knowledgePointIds', message: '至少绑定一个知识点' });
  }
  for (const id of row.knowledgePointIds) {
    if (!knowledgePointExists(id)) {
      errors.push({ rowNumber: row.rowNumber, field: 'knowledgePointIds', message: `知识点不存在：${id}` });
    }
  }
  if (!allowedDifficulties.has(row.difficulty)) {
    errors.push({ rowNumber: row.rowNumber, field: 'difficulty', message: '难度必须是：基础、中等、困难' });
  }
  if (!allowedTypes.has(row.type)) {
    errors.push({ rowNumber: row.rowNumber, field: 'type', message: '题型必须是：选择题、综合题、判断题' });
  }
  if (row.type === '选择题' && row.options.length < 2) {
    errors.push({ rowNumber: row.rowNumber, field: 'options', message: '选择题至少需要两个选项' });
  }
  if (row.type === '判断题' && row.options.length > 0 && row.options.length < 2) {
    errors.push({ rowNumber: row.rowNumber, field: 'options', message: '判断题提供选项时至少需要两个选项' });
  }
  if (row.year !== undefined && (row.year < 1980 || row.year > 2100)) {
    errors.push({ rowNumber: row.rowNumber, field: 'year', message: '年份必须在 1980 到 2100 之间' });
  }
  if (row.expectedTimeSec !== undefined && (row.expectedTimeSec < 10 || row.expectedTimeSec > 7200)) {
    errors.push({ rowNumber: row.rowNumber, field: 'expectedTimeSec', message: '预计用时必须在 10 到 7200 秒之间' });
  }
  return errors;
}

function stringValue(value: unknown) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function listValue(value: unknown) {
  if (Array.isArray(value)) return value.map(stringValue).filter(Boolean);
  return stringValue(value).split('|').map((item) => item.trim()).filter(Boolean);
}

function optionalInteger(value: unknown) {
  const text = stringValue(value);
  if (!text) return undefined;
  const parsed = Number(text);
  return Number.isInteger(parsed) ? parsed : Number.NaN;
}

function parseCsvRecords(content: string) {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    const next = content[index + 1];
    if (quoted) {
      if (char === '"' && next === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      record.push(cell);
      cell = '';
    } else if (char === '\n') {
      record.push(cell);
      records.push(record);
      record = [];
      cell = '';
    } else if (char !== '\r') {
      cell += char;
    }
  }
  record.push(cell);
  records.push(record);
  return records;
}
```

- [ ] **Step 4: Run parser tests and verify GREEN**

Run:

```bash
npm test -- test/question-import.test.js
```

Expected: PASS for all tests in `test/question-import.test.js`.

- [ ] **Step 5: Commit Task 1**

```bash
git add apps/api/src/questions/question-import.ts test/question-import.test.js
git commit -m "feat: parse question bulk imports"
```

---

### Task 2: Backend Import Service And Endpoint

**Files:**
- Modify: `apps/api/src/questions/questions.service.ts`
- Modify: `apps/api/src/questions/questions.controller.ts`
- Modify: `scripts/integration-postgres.mjs`

**Interfaces:**
- Consumes from Task 1:
  - `parseQuestionImportRequest(input: unknown)`
  - `validateQuestionImportRows(rows, knowledgePointExists)`
  - `NormalizedQuestionImportRow`
- Produces:
  - `QuestionsService.importQuestions(input: unknown): Promise<QuestionImportResult>`
  - `POST /teacher/questions/import`

- [ ] **Step 1: Write failing PostgreSQL integration check**

Modify `scripts/integration-postgres.mjs` to add an authenticated teacher/admin import verification after existing auth setup. Add helper code shaped like this, using the script's existing request helper/token variables:

```js
const importResponse = await request('/teacher/questions/import', {
  method: 'POST',
  token: adminToken,
  body: {
    format: 'json',
    questions: [{
      stem: '批量导入测试题：Cache 命中率定义',
      options: ['A.命中次数/访问次数', 'B.访问次数/命中次数'],
      answer: 'A',
      analysis: '命中率等于命中次数除以总访问次数。',
      knowledgePointIds: ['co-cache'],
      difficulty: '基础',
      type: '选择题',
      source: 'Codex 集成测试',
      year: 2026,
      expectedTimeSec: 60,
    }, {
      stem: '批量导入测试题：不存在知识点',
      options: ['A.对', 'B.错'],
      answer: 'A',
      analysis: '这行应该失败。',
      knowledgePointIds: ['missing-point'],
      difficulty: '基础',
      type: '选择题',
      source: 'Codex 集成测试',
    }],
  },
});

assert.equal(importResponse.importedCount, 1);
assert.equal(importResponse.failedCount, 1);
assert.equal(importResponse.errors[0].rowNumber, 2);

const importedQuestions = await request('/teacher/questions', { token: adminToken });
assert.ok(importedQuestions.some((question) => question.stem.includes('批量导入测试题：Cache 命中率定义')));
```

Also verify student rejection:

```js
await assert.rejects(
  () => request('/teacher/questions/import', {
    method: 'POST',
    token: studentToken,
    body: { format: 'json', questions: [] },
  }),
  /403/,
);
```

- [ ] **Step 2: Run integration script and verify RED**

Run:

```bash
npm run test:integration:postgres
```

Expected: FAIL with `404` or route-not-found for `/teacher/questions/import`.

- [ ] **Step 3: Extract shared question creation in `QuestionsService`**

Modify `apps/api/src/questions/questions.service.ts`:

1. Import parser types:

```ts
import {
  parseQuestionImportRequest,
  validateQuestionImportRows,
  type NormalizedQuestionImportRow,
  type QuestionImportError,
} from './question-import';
```

2. Replace `createQuestion(input)` body with a call to a private helper:

```ts
async createQuestion(input: CreateQuestionDto) {
  return this.createQuestionFromValidatedInput({
    ...input,
    rowNumber: 0,
  });
}
```

3. Add:

```ts
async importQuestions(input: unknown) {
  const parsed = parseQuestionImportRequest(input);
  if (parsed.errors.length && parsed.rows.length === 0) {
    return {
      importedCount: 0,
      failedCount: parsed.errors.length,
      importedQuestions: [],
      errors: parsed.errors,
    };
  }

  const checked = validateQuestionImportRows(parsed.rows, (id) => this.knowledgePointIndex.has(id));
  const importedQuestions: Question[] = [];
  const errors: QuestionImportError[] = [...parsed.errors, ...checked.errors];

  for (const row of checked.validRows) {
    importedQuestions.push(await this.createQuestionFromValidatedInput(row));
  }

  return {
    importedCount: importedQuestions.length,
    failedCount: errors.length,
    importedQuestions,
    errors,
  };
}
```

4. Add private helper:

```ts
private async createQuestionFromValidatedInput(input: CreateQuestionDto & { rowNumber?: number }) {
  const question = requireQuestionKnowledgePoint<Question>({
    id: nextQuestionId(this.questions),
    stem: input.stem.trim(),
    options: input.options.map((option) => option.trim()).filter(Boolean),
    answer: input.answer,
    analysis: input.analysis.trim(),
    knowledgePointIds: input.knowledgePointIds,
    difficulty: input.difficulty,
    type: input.type,
    source: input.source,
    year: input.year,
    expectedTimeSec: input.expectedTimeSec ?? 100,
  });

  if (this.persistenceEnabled) {
    await this.prisma.question.create({
      data: {
        id: question.id,
        stem: question.stem,
        options: question.options,
        answer: question.answer,
        analysis: question.analysis,
        difficulty: toPrismaDifficulty(question.difficulty),
        type: toPrismaQuestionType(question.type),
        source: question.source,
        year: question.year,
        expectedTimeSec: question.expectedTimeSec,
        knowledgePoints: {
          create: question.knowledgePointIds.map((knowledgePointId) => ({ knowledgePointId })),
        },
      },
    });
  }

  this.questions.push(question);
  this.reviewItems.push(createQuestionReviewItem(question));
  await this.saveReviewItems();
  return question;
}
```

5. Extract the existing review item literal into:

```ts
function createQuestionReviewItem(question: Question): ReviewItem {
  return {
    id: `review-question-${question.id}`,
    contentType: 'question',
    relatedId: question.id,
    title: question.stem,
    summary: `教师新增题目，绑定 ${question.knowledgePointIds.length} 个知识点，来源：${question.source}`,
    status: 'pending',
    riskLevel: 'medium',
    reviewReason: '教师新增题目需要确认题干、答案、解析和知识点绑定是否准确。',
    suggestedAction: '检查标准答案、解析步骤、难度和知识点绑定；确认无误后通过审核。',
    createdAt: new Date().toISOString(),
  };
}
```

- [ ] **Step 4: Add controller endpoint**

Modify `TeacherQuestionsController` in `apps/api/src/questions/questions.controller.ts`:

```ts
  @Post('import')
  importQuestions(@Body() input: unknown) {
    return this.questionsService.importQuestions(input);
  }
```

- [ ] **Step 5: Run focused and integration tests**

Run:

```bash
npm test -- test/question-import.test.js
npm run test:integration:postgres
```

Expected: both PASS. The integration output should include the existing `"ok": true`.

- [ ] **Step 6: Commit Task 2**

```bash
git add apps/api/src/questions/questions.service.ts apps/api/src/questions/questions.controller.ts scripts/integration-postgres.mjs
git commit -m "feat: import teacher question batches"
```

---

### Task 3: Frontend API Types And Client

**Files:**
- Modify: `apps/web/src/api/types.ts`
- Modify: `apps/web/src/api/endpoints/teacher.ts`
- Test: `test/appLogic.test.js`

**Interfaces:**
- Consumes from Task 2:
  - `POST /teacher/questions/import`
- Produces:
  - `QuestionImportFormat`
  - `QuestionImportError`
  - `QuestionImportResult`
  - `QuestionImportRequest`
  - `importTeacherQuestions(input: QuestionImportRequest): Promise<QuestionImportResult>`

- [ ] **Step 1: Write failing static API test**

Append to `test/appLogic.test.js`:

```js
test('teacher API exposes question bulk import endpoint', () => {
  const apiSource = readFileSync(new URL('../apps/web/src/api/endpoints/teacher.ts', import.meta.url), 'utf8');
  const typeSource = readFileSync(new URL('../apps/web/src/api/types.ts', import.meta.url), 'utf8');

  assert.match(typeSource, /export interface QuestionImportResult/);
  assert.match(apiSource, /export async function importTeacherQuestions/);
  assert.match(apiSource, /\\/teacher\\/questions\\/import/);
});
```

If `readFileSync` is not already imported in `test/appLogic.test.js`, add:

```js
import { readFileSync } from 'node:fs';
```

- [ ] **Step 2: Run test and verify RED**

Run:

```bash
npm test -- test/appLogic.test.js
```

Expected: FAIL because `QuestionImportResult` and `importTeacherQuestions` do not exist.

- [ ] **Step 3: Add frontend types**

Modify `apps/web/src/api/types.ts` near teacher types:

```ts
export type QuestionImportFormat = 'csv' | 'json';

export interface QuestionImportError {
  rowNumber: number;
  field?: string;
  message: string;
}

export interface QuestionImportJsonRow extends CreateTeacherQuestionInput {}

export type QuestionImportRequest =
  | { format: 'csv'; content: string }
  | { format: 'json'; questions: QuestionImportJsonRow[] };

export interface QuestionImportResult {
  importedCount: number;
  failedCount: number;
  importedQuestions: Question[];
  errors: QuestionImportError[];
}
```

- [ ] **Step 4: Add API client function**

Modify `apps/web/src/api/endpoints/teacher.ts` import line to include new types:

```ts
import type {
  Question,
  KnowledgePoint,
  GeneratedPaper,
  PaperSubmitResult,
  CreateTeacherQuestionInput,
  CreateKnowledgePointInput,
  GeneratePaperInput,
  QuestionImportRequest,
  QuestionImportResult,
} from '../types';
```

Add:

```ts
export async function importTeacherQuestions(input: QuestionImportRequest): Promise<QuestionImportResult> {
  const response = await authenticatedFetch(`${API_BASE_URL}/teacher/questions/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(`Teacher question import failed with ${response.status}`);
  return response.json() as Promise<QuestionImportResult>;
}
```

- [ ] **Step 5: Run test and typecheck**

Run:

```bash
npm test -- test/appLogic.test.js
npm run build:web
```

Expected: both PASS.

- [ ] **Step 6: Commit Task 3**

```bash
git add apps/web/src/api/types.ts apps/web/src/api/endpoints/teacher.ts test/appLogic.test.js
git commit -m "feat: add teacher import API client"
```

---

### Task 4: Teacher Workspace Import Panel

**Files:**
- Modify: `apps/web/src/features/teacher/TeacherWorkspace.tsx`
- Modify: `apps/web/src/App.tsx`
- Modify: `apps/web/src/styles.css`
- Test: `test/appLogic.test.js`

**Interfaces:**
- Consumes from Task 3:
  - `importTeacherQuestions(input)`
  - `QuestionImportResult`
- Produces:
  - UI props on `TeacherWorkspace`:
    - `questionImportFormat: 'csv' | 'json'`
    - `questionImportContent: string`
    - `questionImportResult: QuestionImportResult | null`
    - `questionImportBusy: boolean`
    - `onQuestionImportFormatChange(format: 'csv' | 'json'): void`
    - `onQuestionImportContentChange(content: string): void`
    - `onFillQuestionImportSample(): void`
    - `onImportQuestions(): void`

- [ ] **Step 1: Write failing UI static test**

Append to `test/appLogic.test.js`:

```js
test('teacher workspace renders paste-based question bulk import controls', () => {
  const workspaceSource = readFileSync(new URL('../apps/web/src/features/teacher/TeacherWorkspace.tsx', import.meta.url), 'utf8');
  const appSource = readFileSync(new URL('../apps/web/src/App.tsx', import.meta.url), 'utf8');

  assert.match(workspaceSource, /批量导入题目/);
  assert.match(workspaceSource, /questionImportContent/);
  assert.match(workspaceSource, /导入示例/);
  assert.match(appSource, /handleImportTeacherQuestions/);
});
```

- [ ] **Step 2: Run test and verify RED**

Run:

```bash
npm test -- test/appLogic.test.js
```

Expected: FAIL because the import panel strings and handler do not exist.

- [ ] **Step 3: Wire App state and handler**

Modify imports in `apps/web/src/App.tsx`:

```ts
import {
  createKnowledgePoint,
  createTeacherQuestion,
  deleteTeacherQuestion,
  fetchQuestions,
  generatePaper,
  importTeacherQuestions,
  submitPaper,
  updateTeacherQuestion,
} from './api';
import type { QuestionImportFormat, QuestionImportResult } from './api';
```

Add state near other teacher state:

```ts
const [questionImportFormat, setQuestionImportFormat] = useState<QuestionImportFormat>('csv');
const [questionImportContent, setQuestionImportContent] = useState('');
const [questionImportResult, setQuestionImportResult] = useState<QuestionImportResult | null>(null);
const [questionImportBusy, setQuestionImportBusy] = useState(false);
```

Add sample:

```ts
const questionImportSampleCsv = [
  'stem,options,answer,analysis,knowledgePointIds,difficulty,type,source,year,expectedTimeSec',
  '"Cache 命中率如何计算？","A.命中次数/访问次数|B.访问次数/命中次数|C.缺失次数/访问次数|D.访问次数/缺失次数","A","命中率等于命中次数除以总访问次数。","co-cache","基础","选择题","内测样例",2026,60',
].join('\n');
```

Add handlers:

```ts
function handleFillQuestionImportSample() {
  setQuestionImportFormat('csv');
  setQuestionImportContent(questionImportSampleCsv);
  setQuestionImportResult(null);
}

async function handleImportTeacherQuestions() {
  const content = questionImportContent.trim();
  if (!content) {
    setTeacherStatus('请先粘贴 CSV 或 JSON 题目内容。');
    return;
  }
  setQuestionImportBusy(true);
  setTeacherStatus('正在批量导入题目...');
  try {
    const payload = questionImportFormat === 'csv'
      ? { format: 'csv' as const, content }
      : { format: 'json' as const, questions: JSON.parse(content) };
    const result = await importTeacherQuestions(payload);
    setQuestionImportResult(result);
    const nextQuestions = await fetchQuestions();
    setTeacherQuestionList(nextQuestions);
    setTeacherStatus(`批量导入完成：成功 ${result.importedCount} 题，失败 ${result.failedCount} 行。`);
  } catch (error) {
    setTeacherStatus(error instanceof SyntaxError ? 'JSON 格式无法解析，请检查数组结构。' : '题目批量导入失败，请检查内容格式和登录权限。');
  } finally {
    setQuestionImportBusy(false);
  }
}
```

Pass props to `TeacherWorkspace`:

```tsx
questionImportFormat={questionImportFormat}
questionImportContent={questionImportContent}
questionImportResult={questionImportResult}
questionImportBusy={questionImportBusy}
onQuestionImportFormatChange={setQuestionImportFormat}
onQuestionImportContentChange={setQuestionImportContent}
onFillQuestionImportSample={handleFillQuestionImportSample}
onImportQuestions={handleImportTeacherQuestions}
```

- [ ] **Step 4: Render import panel**

Modify `TeacherWorkspaceProps` in `apps/web/src/features/teacher/TeacherWorkspace.tsx` with the props from Step 3 and import `Upload` from `lucide-react`.

Add this panel after `<p className="task-status">...`:

```tsx
      <div className="question-import-panel">
        <div className="question-import-header">
          <div>
            <strong>批量导入题目</strong>
            <span>粘贴 CSV 或 JSON，一次最多 200 道。</span>
          </div>
          <div className="segmented-control" aria-label="导入格式">
            <button type="button" className={props.questionImportFormat === 'csv' ? 'active' : ''} onClick={() => props.onQuestionImportFormatChange('csv')}>CSV</button>
            <button type="button" className={props.questionImportFormat === 'json' ? 'active' : ''} onClick={() => props.onQuestionImportFormatChange('json')}>JSON</button>
          </div>
        </div>
        <textarea
          className="question-import-textarea"
          value={props.questionImportContent}
          onChange={(event) => props.onQuestionImportContentChange(event.target.value)}
          placeholder={props.questionImportFormat === 'csv' ? 'stem,options,answer,analysis,knowledgePointIds,difficulty,type,source,year,expectedTimeSec' : '[{\"stem\":\"题干\",\"options\":[\"A.选项1\",\"B.选项2\"],\"answer\":\"A\"}]'}
        />
        <div className="question-import-actions">
          <button type="button" className="secondary-action" onClick={props.onFillQuestionImportSample}>导入示例</button>
          <button type="button" className="primary-action" onClick={props.onImportQuestions} disabled={props.questionImportBusy}>
            <Upload size={18} /> {props.questionImportBusy ? '导入中...' : '开始导入'}
          </button>
        </div>
        {props.questionImportResult ? (
          <div className="question-import-result">
            <strong>成功 {props.questionImportResult.importedCount} 题，失败 {props.questionImportResult.failedCount} 行</strong>
            {props.questionImportResult.errors.length ? (
              <div className="question-import-errors">
                {props.questionImportResult.errors.slice(0, 8).map((error) => (
                  <span key={`${error.rowNumber}-${error.field ?? 'row'}-${error.message}`}>第 {error.rowNumber} 行{error.field ? ` · ${error.field}` : ''}：{error.message}</span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
```

- [ ] **Step 5: Add restrained CSS**

Modify `apps/web/src/styles.css`:

```css
.question-import-panel {
  display: grid;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
}

.question-import-header,
.question-import-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.question-import-header div:first-child {
  display: grid;
  gap: 4px;
}

.question-import-header span,
.question-import-result span {
  color: var(--muted);
  font-size: 13px;
}

.segmented-control {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}

.segmented-control button {
  border: 0;
  border-radius: 0;
  padding: 8px 12px;
  background: transparent;
  color: var(--muted);
}

.segmented-control button.active {
  background: var(--accent);
  color: white;
}

.question-import-textarea {
  width: 100%;
  min-height: 132px;
  resize: vertical;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  font: 13px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
  color: var(--text);
  background: var(--background);
}

.question-import-result,
.question-import-errors {
  display: grid;
  gap: 8px;
}

.question-import-errors span {
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--warning-soft);
  color: var(--text);
}
```

If variables like `--surface`, `--border`, `--accent`, `--background`, or `--warning-soft` do not exist, use the closest existing CSS variables in `styles.css`; do not introduce a new one-note palette.

- [ ] **Step 6: Run test and build**

Run:

```bash
npm test -- test/appLogic.test.js
npm run build:web
```

Expected: both PASS. Build must have no TypeScript errors.

- [ ] **Step 7: Commit Task 4**

```bash
git add apps/web/src/App.tsx apps/web/src/features/teacher/TeacherWorkspace.tsx apps/web/src/styles.css test/appLogic.test.js
git commit -m "feat: add teacher question import panel"
```

---

### Task 5: Full Verification And Documentation

**Files:**
- Modify: `docs/student-trial-guide.md` or `docs/deployment-checklist.md` if an existing section fits
- Optional Create: `docs/question-import-template.csv`

**Interfaces:**
- Consumes all prior tasks.
- Produces documented import template and full verification evidence.

- [ ] **Step 1: Add import template documentation**

If `docs/deployment-checklist.md` has a content preparation section, add:

Add this text:

```markdown
### 408 题库批量导入

内测题库建议先导入 120-200 道高质量题。CSV 字段：

stem,options,answer,analysis,knowledgePointIds,difficulty,type,source,year,expectedTimeSec
"Cache 命中率如何计算？","A.命中次数/访问次数|B.访问次数/命中次数|C.缺失次数/访问次数|D.访问次数/缺失次数","A","命中率等于命中次数除以总访问次数。","co-cache","基础","选择题","内测样例",2026,60

多个知识点使用 `|` 分隔。导入前确认每个知识点 id 已存在。
```

- [ ] **Step 2: Run full local verification**

Run:

```bash
npm test
npm run test:integration:postgres
npm run build:api
npm run build:web
```

Expected:

- `npm test`: all tests pass.
- `npm run test:integration:postgres`: `"ok": true` and no failed assertions.
- `npm run build:api`: exit 0.
- `npm run build:web`: exit 0.

- [ ] **Step 3: Run diff hygiene**

Run:

```bash
git diff --check
git status --short --branch
```

Expected:

- `git diff --check`: no output and exit 0.
- `git status --short --branch`: only intended files modified before commit.

- [ ] **Step 4: Commit Task 5**

```bash
git add docs/deployment-checklist.md docs/question-import-template.csv
git commit -m "docs: document question import template"
```

If only one doc file changed, stage only that file.

- [ ] **Step 5: Prepare for review**

Run:

```bash
git log --oneline origin/codex/deployment-ready..HEAD
```

Expected: commits for spec, parser, API endpoint, frontend panel, and docs.

---

## Self-Review

Spec coverage:

- CSV and JSON formats are implemented in Task 1.
- Row validation rules, including knowledge point existence, limits, year, and expected time bounds, are implemented in Task 1 and wired in Task 2.
- Teacher/admin endpoint and student rejection are implemented and integration-tested in Task 2.
- Partial success result shape is implemented in Task 2.
- Frontend API and UI are implemented in Tasks 3 and 4.
- Documentation and rollout template are covered in Task 5.

Placeholder scan:

- No placeholder markers or unspecified implementation steps remain.
- Where exact existing script variables may differ in `scripts/integration-postgres.mjs`, the plan explicitly says to use the script's existing request helper/token variables and gives the exact assertion shape.

Type consistency:

- `QuestionImportRequest`, `QuestionImportResult`, `QuestionImportError`, and `QuestionImportFormat` are consistently named across backend, frontend, and tests.
- `TeacherWorkspace` prop names match the `App.tsx` handler and state names.
