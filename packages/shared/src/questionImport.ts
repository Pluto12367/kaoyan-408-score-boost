import type { Difficulty, QuestionType } from './domain';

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

export interface NormalizedQuestionImportRow {
  rowNumber: number;
  stem: string;
  options: string[];
  answer: string;
  analysis: string;
  knowledgePointIds: string[];
  difficulty: Difficulty;
  type: QuestionType;
  source: string;
  year?: number;
  expectedTimeSec?: number;
}

export interface QuestionImportParseResult {
  rows: NormalizedQuestionImportRow[];
  errors: QuestionImportError[];
}

const importLimit = 200;
const requiredHeaders = ['stem', 'answer', 'analysis', 'knowledgePointIds', 'difficulty', 'type', 'source'];
const allowedDifficulties = new Set(['基础', '中等', '困难']);
const allowedTypes = new Set(['选择题', '综合题', '判断题']);

export function parseQuestionImportRequest(input: unknown): QuestionImportParseResult {
  const payload = input as { format?: unknown; content?: unknown; questions?: unknown };
  if (payload?.format === 'csv') {
    return parseCsvImport(typeof payload.content === 'string' ? payload.content : '');
  }
  if (payload?.format === 'json') {
    return parseJsonImport(payload.questions);
  }
  return {
    rows: [],
    errors: [{ rowNumber: 0, field: 'format', message: 'IMPORT_FORMAT_REQUIRED' }],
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

function parseCsvImport(content: string): QuestionImportParseResult {
  const trimmed = content.trim();
  if (!trimmed) {
    return { rows: [], errors: [{ rowNumber: 0, field: 'content', message: 'IMPORT_CONTENT_REQUIRED' }] };
  }

  const records = parseCsvRecords(trimmed);
  if (records.length < 2) {
    return { rows: [], errors: [{ rowNumber: 0, field: 'content', message: 'CSV_REQUIRES_HEADER_AND_ROWS' }] };
  }

  const headers = records[0].map((item) => item.trim());
  const missingHeader = requiredHeaders.find((header) => !headers.includes(header));
  if (missingHeader) {
    return { rows: [], errors: [{ rowNumber: 1, field: missingHeader, message: `CSV_MISSING_HEADER:${missingHeader}` }] };
  }

  const dataRecords = records.slice(1).filter((record) => record.some((cell) => cell.trim()));
  if (dataRecords.length > importLimit) {
    return { rows: [], errors: [{ rowNumber: 0, message: `IMPORT_LIMIT_EXCEEDED:${importLimit}` }] };
  }

  return {
    rows: dataRecords.map((record, index) => {
      const raw: Record<string, string> = {};
      headers.forEach((header, cellIndex) => {
        raw[header] = record[cellIndex] ?? '';
      });
      return normalizeRow(raw, index + 2);
    }),
    errors: [],
  };
}

function parseJsonImport(questions: unknown): QuestionImportParseResult {
  if (!Array.isArray(questions)) {
    return { rows: [], errors: [{ rowNumber: 0, field: 'questions', message: 'JSON_QUESTIONS_ARRAY_REQUIRED' }] };
  }
  if (questions.length > importLimit) {
    return { rows: [], errors: [{ rowNumber: 0, message: `IMPORT_LIMIT_EXCEEDED:${importLimit}` }] };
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
    difficulty: stringValue(row.difficulty) as Difficulty,
    type: stringValue(row.type) as QuestionType,
    source: stringValue(row.source),
    year: optionalInteger(row.year),
    expectedTimeSec: optionalInteger(row.expectedTimeSec),
  };
}

function validateOneRow(row: NormalizedQuestionImportRow, knowledgePointExists: (id: string) => boolean) {
  const errors: QuestionImportError[] = [];
  if (!row.stem) errors.push({ rowNumber: row.rowNumber, field: 'stem', message: 'STEM_REQUIRED' });
  if (!row.answer) errors.push({ rowNumber: row.rowNumber, field: 'answer', message: 'ANSWER_REQUIRED' });
  if (!row.analysis) errors.push({ rowNumber: row.rowNumber, field: 'analysis', message: 'ANALYSIS_REQUIRED' });
  if (!row.source) errors.push({ rowNumber: row.rowNumber, field: 'source', message: 'SOURCE_REQUIRED' });
  if (!row.knowledgePointIds.length) {
    errors.push({ rowNumber: row.rowNumber, field: 'knowledgePointIds', message: 'KNOWLEDGE_POINT_REQUIRED' });
  }
  for (const id of row.knowledgePointIds) {
    if (!knowledgePointExists(id)) {
      errors.push({ rowNumber: row.rowNumber, field: 'knowledgePointIds', message: `KNOWLEDGE_POINT_NOT_FOUND:${id}` });
    }
  }
  if (!allowedDifficulties.has(row.difficulty)) {
    errors.push({ rowNumber: row.rowNumber, field: 'difficulty', message: 'DIFFICULTY_INVALID' });
  }
  if (!allowedTypes.has(row.type)) {
    errors.push({ rowNumber: row.rowNumber, field: 'type', message: 'QUESTION_TYPE_INVALID' });
  }
  if (row.type === '选择题' && row.options.length < 2) {
    errors.push({ rowNumber: row.rowNumber, field: 'options', message: 'CHOICE_OPTIONS_REQUIRED' });
  }
  if (row.type === '判断题' && row.options.length > 0 && row.options.length < 2) {
    errors.push({ rowNumber: row.rowNumber, field: 'options', message: 'TRUE_FALSE_OPTIONS_INCOMPLETE' });
  }
  if (Number.isNaN(row.year) || (row.year !== undefined && (row.year < 1980 || row.year > 2100))) {
    errors.push({ rowNumber: row.rowNumber, field: 'year', message: 'YEAR_OUT_OF_RANGE' });
  }
  if (
    Number.isNaN(row.expectedTimeSec)
    || (row.expectedTimeSec !== undefined && (row.expectedTimeSec < 10 || row.expectedTimeSec > 7200))
  ) {
    errors.push({ rowNumber: row.rowNumber, field: 'expectedTimeSec', message: 'EXPECTED_TIME_OUT_OF_RANGE' });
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
