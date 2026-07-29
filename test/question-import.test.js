import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  parseQuestionImportRequest,
  validateQuestionImportRows,
} from '../packages/shared/dist/questionImport.js';

test('parses CSV import rows with quoted commas and pipe-separated lists', () => {
  const csv = [
    'stem,options,answer,analysis,knowledgePointIds,difficulty,type,source,year,expectedTimeSec',
    '"How is cache hit rate calculated?","A.Hits / visits|B.Visits / hits","A","Use hits divided by total visits.","co-cache|ds-tree","中等","选择题","Adapted question",2024,100',
  ].join('\n');

  const result = parseQuestionImportRequest({ format: 'csv', content: csv });

  assert.equal(result.errors.length, 0);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].rowNumber, 2);
  assert.equal(result.rows[0].stem, 'How is cache hit rate calculated?');
  assert.deepEqual(result.rows[0].options, ['A.Hits / visits', 'B.Visits / hits']);
  assert.deepEqual(result.rows[0].knowledgePointIds, ['co-cache', 'ds-tree']);
  assert.equal(result.rows[0].year, 2024);
  assert.equal(result.rows[0].expectedTimeSec, 100);
});

test('normalizes JSON import rows', () => {
  const result = parseQuestionImportRequest({
    format: 'json',
    questions: [{
      stem: 'Process synchronization checkpoint',
      options: ['A.Mutex', 'B.Sharing'],
      answer: 'A',
      analysis: 'Mutex protects critical sections.',
      knowledgePointIds: ['os-sync'],
      difficulty: '基础',
      type: '选择题',
      source: 'Original',
      year: '2026',
      expectedTimeSec: '80',
    }],
  });

  assert.equal(result.errors.length, 0);
  assert.equal(result.rows[0].rowNumber, 1);
  assert.equal(result.rows[0].difficulty, '基础');
  assert.equal(result.rows[0].type, '选择题');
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
      analysis: 'Analysis',
      knowledgePointIds: ['missing-point'],
      difficulty: 'Very hard',
      type: '选择题',
      source: 'Original',
      year: 1979,
      expectedTimeSec: 3,
    }],
  });

  const checked = validateQuestionImportRows(parsed.rows, (id) => id === 'co-cache');
  const messages = checked.errors.map((item) => item.message).join('\n');

  assert.equal(checked.validRows.length, 0);
  assert.match(messages, /STEM_REQUIRED/);
  assert.match(messages, /KNOWLEDGE_POINT_NOT_FOUND:missing-point/);
  assert.match(messages, /DIFFICULTY_INVALID/);
  assert.match(messages, /CHOICE_OPTIONS_REQUIRED/);
  assert.match(messages, /YEAR_OUT_OF_RANGE/);
  assert.match(messages, /EXPECTED_TIME_OUT_OF_RANGE/);
});

test('rejects more than 200 import rows before row validation', () => {
  const questions = Array.from({ length: 201 }, (_, index) => ({
    stem: `Question ${index}`,
    options: ['A.Right', 'B.Wrong'],
    answer: 'A',
    analysis: 'Analysis',
    knowledgePointIds: ['co-cache'],
    difficulty: '基础',
    type: '选择题',
    source: 'Original',
  }));

  const result = parseQuestionImportRequest({ format: 'json', questions });

  assert.equal(result.rows.length, 0);
  assert.equal(result.errors[0].rowNumber, 0);
  assert.match(result.errors[0].message, /IMPORT_LIMIT_EXCEEDED:200/);
});

test('backend and frontend use the documented import result contract keys', () => {
  const serviceSource = readFileSync('apps/api/src/questions/questions.service.ts', 'utf8');
  const webTypeSource = readFileSync('apps/web/src/api/types.ts', 'utf8');

  assert.match(serviceSource, /importedCount/);
  assert.match(serviceSource, /importedQuestions/);
  assert.doesNotMatch(serviceSource, /createdCount: createdQuestions\.length/);
  assert.match(webTypeSource, /importedCount: number/);
  assert.match(webTypeSource, /importedQuestions: Question\[\]/);
});

test('backend rejects request-level import parse failures with bad request', () => {
  const serviceSource = readFileSync('apps/api/src/questions/questions.service.ts', 'utf8');

  assert.match(serviceSource, /isRequestLevelImportError/);
  assert.match(serviceSource, /throw new BadRequestException\(\{ errors: parsed\.errors \}\)/);
});
