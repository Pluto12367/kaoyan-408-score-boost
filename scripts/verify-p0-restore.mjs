// Isolated rehearsal only. Requires a fresh p005-isolated container and the
// browser demo fixtures (--fixtures-only, SEED_RUN_ID=p005trial). Never drops a DB.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PDFDocument } from 'pdf-lib';

const container = 'p005-isolated';
const source = 'kaoyan408_test';
const target = 'kaoyan408_restore';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
assert.equal(docker('port', container, '5432/tcp'), '127.0.0.1:55432');
const inside = (...args) => docker('exec', container, ...args);
const sql = (db, query) => inside('psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db, '-c', query);
assert.equal(sql('postgres', "select count(*) from pg_database where datname='kaoyan408_restore'"), '0');
const root = mkdtempSync(join(tmpdir(), 'p006-'));
const hash = data => createHash('sha256').update(data).digest('hex');
const db = new PrismaClient({ datasourceUrl: 'postgresql://postgres:postgres@127.0.0.1:55432/kaoyan408_test?schema=public' });
const id = randomUUID();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const doc = await PDFDocument.create();
doc.addPage().drawImage(await doc.embedPng(png));
const pdf = await doc.save();
const storageKey = 'permanent/' + hash(png).slice(0, 2) + '/' + hash(png) + '.png';
const originalStorageKey = 'incoming/' + id + '.pdf';
for (const [key, data] of [[storageKey, png], [originalStorageKey, pdf]]) {
  const dest = join(root, 'source', key);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, data);
}
try {
  await db.questionImportBatch.create({ data: {
    id, uploadedById: 'bv-admin-p005trial', originalFileName: 'rehearsal.pdf',
    originalStorageKey, fileSha256: hash(pdf), fileType: 'pdf', source: 'test',
    rightsConfirmed: true, expiresAt: new Date(Date.now() + 86400000),
    assets: { create: { scope: 'permanent', storageKey, mediaType: 'image/png',
      sha256: hash(png), byteSize: png.length, questionId: 'bv-q-a-p005trial', promotedAt: new Date() } },
  } });
} finally { await db.$disconnect(); }

// Export files independently of PostgreSQL. Compare every public table,
// including empty ones, in deterministic row order before any smoke writes.
const dump = '/tmp/' + id + '.dump';
inside('pg_dump', '-U', 'postgres', '-Fc', '-f', dump, source);
cpSync(join(root, 'source'), join(root, 'backup'), { recursive: true });
const started = Date.now();
inside('createdb', '-U', 'postgres', '-T', 'template0', target);
inside('pg_restore', '--exit-on-error', '--no-owner', '-U', 'postgres', '-d', target, dump);
cpSync(join(root, 'backup'), join(root, 'restored'), { recursive: true });
const restoreMs = Date.now() - started;
const tables = sql(source, "select tablename from pg_tables where schemaname='public' order by 1").split(/\r?\n/);
assert.ok(tables.includes('QuestionImportAsset'));
const digest = tables.map(name => {
  assert.match(name, /^\w+$/);
  return `select '${name}', count(*), md5(string_agg(row_to_json(r)::text, E'\\n' order by row_to_json(r)::text)) from public."${name}" r`;
}).join(' union all ') + ' order by 1';
const before = sql(source, digest);
assert.equal(sql(target, digest), before);
for (const [key, data] of [[storageKey, png], [originalStorageKey, pdf]]) {
  assert.equal(hash(readFileSync(join(root, 'restored', key))), hash(data));
}
console.log({ restoreMs, tables: tables.length, fingerprint: hash(before), root });
console.log(before.split(/\r?\n/).filter(row => /^(User|StudyTask|StudyPlan|QuestionImportAsset|RuntimeState|PracticeRecord|AssessmentHistoryItem)\|/.test(row)));
