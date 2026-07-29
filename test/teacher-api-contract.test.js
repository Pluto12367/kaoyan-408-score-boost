import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('teacher API client exposes the bulk question import endpoint', () => {
  const source = readFileSync('apps/web/src/api/endpoints/teacher.ts', 'utf8');

  assert.match(source, /export async function importTeacherQuestions/);
  assert.match(source, /\/teacher\/questions\/import/);
});

test('teacher workspace renders question import row-level errors', () => {
  const source = readFileSync('apps/web/src/features/teacher/TeacherWorkspace.tsx', 'utf8');

  assert.match(source, /importResult/);
  assert.match(source, /importResult\.errors/);
  assert.match(source, /question-import-errors/);
});
