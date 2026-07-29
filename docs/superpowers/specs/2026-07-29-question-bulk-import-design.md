# Question Bulk Import Design

## Goal

Add a low-cost internal-beta bulk import flow for 408 question content so teachers and admins can load curated CSV or JSON batches into the existing PostgreSQL-backed question bank without entering every question by hand.

## Scope

This feature covers teacher/admin question import only. It does not add Excel parsing, file storage, AI tagging, duplicate detection, or copyright screening automation. Those can be added after the first real 408 content batch is validated.

## Users

- Teachers import and maintain classroom or chapter-level questions.
- Admins import reviewed content batches and check import quality through the existing review queue.
- Students only see imported questions through existing question list, practice set, paper, and report flows.

## Import Formats

The backend accepts two payload shapes:

1. CSV text:

```csv
stem,options,answer,analysis,knowledgePointIds,difficulty,type,source,year,expectedTimeSec
"题干","A.选项1|B.选项2|C.选项3|D.选项4","B","解析","co-cache","中等","选择题","真题改编",2024,100
```

2. JSON array:

```json
[
  {
    "stem": "题干",
    "options": ["A.选项1", "B.选项2", "C.选项3", "D.选项4"],
    "answer": "B",
    "analysis": "解析",
    "knowledgePointIds": ["co-cache"],
    "difficulty": "中等",
    "type": "选择题",
    "source": "真题改编",
    "year": 2024,
    "expectedTimeSec": 100
  }
]
```

CSV list fields use `|` as the separator. The importer trims whitespace around values. Empty optional values are ignored.

## Validation Rules

Each row must satisfy the same rules as single question creation plus import-specific limits:

- `stem`, `answer`, `analysis`, `difficulty`, `type`, and `source` are required.
- `knowledgePointIds` must contain at least one id.
- Every `knowledgePointId` must exist in the active knowledge point catalog.
- `difficulty` must be one of `基础`, `中等`, `困难`.
- `type` must be one of `选择题`, `综合题`, `判断题`.
- `选择题` must have at least two non-empty options.
- `判断题` must have at least two options when options are supplied; default labels are not invented by the importer.
- `year`, when supplied, must be an integer between 1980 and 2100.
- `expectedTimeSec`, when supplied, must be an integer between 10 and 7200.
- A single import request may contain at most 200 rows.

Invalid rows are not imported. Valid rows are imported and invalid rows are returned with row numbers and error messages.

## API Design

Add one endpoint:

```http
POST /teacher/questions/import
Authorization: Bearer <teacher-or-admin-token>
Content-Type: application/json
```

Request:

```ts
type QuestionImportRequest =
  | { format: 'csv'; content: string }
  | { format: 'json'; questions: QuestionImportJsonRow[] };
```

Response:

```ts
interface QuestionImportResult {
  importedCount: number;
  failedCount: number;
  importedQuestions: Question[];
  errors: Array<{
    rowNumber: number;
    field?: string;
    message: string;
  }>;
}
```

`rowNumber` is 1-based for JSON array items. For CSV, `rowNumber` matches the source file line number including the header line, so the first data row is row 2.

## Data Flow

1. Teacher/admin pastes CSV text or JSON text in the teacher workspace.
2. Frontend parses only enough to choose `format`; authoritative parsing and validation happen in the API.
3. API normalizes rows into existing `CreateQuestionDto` shape.
4. API validates each row and imports valid rows through a shared service method.
5. Each imported question is persisted to PostgreSQL and appended to the in-memory service cache.
6. Each imported question creates a pending review item, matching the existing single-question creation behavior.
7. Frontend refreshes the teacher question list and shows import counts plus row-level errors.

## Frontend Design

Add a compact import panel to the existing teacher question management area:

- Format selector: CSV or JSON.
- Text area for pasted content.
- Import button.
- Sample CSV button that fills the text area with one valid row.
- Result summary: imported count, failed count.
- Error list with row number, field, and reason.

The panel should not use browser file upload in the first version. Paste-based import is enough for internal beta and avoids file handling risk.

## Error Handling

- Unauthenticated users receive the existing auth error behavior.
- Student users receive `403`.
- Empty content returns `400`.
- Unsupported format returns `400`.
- More than 200 rows returns `400` and imports nothing.
- Mixed valid and invalid rows return `200` with partial success details.
- Database failure returns the normal API error and should not report successful imports for rows that were not persisted.

## Testing

Unit/API tests should cover:

- CSV parsing with quoted commas and pipe-separated lists.
- JSON import with valid rows.
- Invalid rows returning row numbers and messages.
- Unknown knowledge point rejection.
- 200-row limit.
- Teacher/admin authorization and student rejection.
- Imported questions are visible from `GET /teacher/questions`.
- Imported valid questions create review queue items.

Frontend tests in this repo can remain smoke-level unless the existing test harness already supports component interaction. At minimum, static tests should ensure the teacher API client exposes the import function and the teacher workspace contains the import panel copy.

## Rollout

This feature is safe for staging immediately. For student-facing internal beta, first import a small curated batch of 20-30 questions, verify answers and knowledge point bindings, then import the full first batch of 120-200 questions.
