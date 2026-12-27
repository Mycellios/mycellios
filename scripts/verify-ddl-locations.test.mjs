import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DDL, misplacedDdl, schemaLock, schemaText, stringLiterals } from './verify-ddl-locations.mjs';

const config = { schemaPaths: ['src/storage/', 'src/coordinator/node-auto-update.ts'], ignoredPaths: ['tests/'] };

test('recognises schema statements, not prose about them', () => {
  for (const sql of ['CREATE TABLE IF NOT EXISTS jobs (id text)', 'alter table jobs add column x int', 'CREATE UNIQUE INDEX a ON b(c)', 'create or replace function f()', 'DROP TYPE status'])
    assert.ok(DDL.test(sql), sql);
  for (const text of ['create a table of results', 'the index is created later', 'altering the plan']) assert.ok(!DDL.test(text), text);
});

test('reports DDL only outside schema and ignored paths', () => {
  const files = {
    'src/storage/database.ts': 'CREATE TABLE a (id int)',
    'src/coordinator/node-auto-update.ts': 'ALTER TABLE b ADD COLUMN c int',
    'src/coordinator/node-auto-update-extra.ts': 'ALTER TABLE b ADD COLUMN c int',
    'src/coordinator/jobs.ts': 'const sql = `CREATE INDEX jobs_by_state ON jobs (state)`',
    'tests/fixture.test.ts': 'CREATE TABLE t (id int)',
    'docs/notes.md': 'CREATE TABLE in docs',
    'src/coordinator/plain.ts': 'export const x = 1',
  };
  assert.deepEqual(misplacedDdl(Object.keys(files), file => files[file], config), [
    'src/coordinator/jobs.ts',
    'src/coordinator/node-auto-update-extra.ts',
  ]);
});

test('finds string and template literals without reading comments', () => {
  const source = "// don't `CREATE TABLE x`\nconst a = 'one'; /* \"two\" */ const b = `t ${f(\"in\")} ${'`'}`;";
  assert.deepEqual(stringLiterals(source), ["'one'", "`t ${f(\"in\")} ${'`'}`"]);
});

test('schema text ignores code and comment edits but not SQL or version edits', () => {
  const base = 'const SCHEMA_VERSION = 3;\nexport function f() { return 1; }\nconst sql = `CREATE TABLE a (\n  id int\n)`;';
  const codeEdit = '// note\nconst SCHEMA_VERSION = 3;\nexport function f() { return 2; }\nconst sql = `CREATE TABLE a ( id int )`;';
  assert.equal(schemaText('x.ts', codeEdit), schemaText('x.ts', base));
  assert.notEqual(schemaText('x.ts', base.replace('id int', 'id bigint')), schemaText('x.ts', base));
  assert.notEqual(schemaText('x.ts', base.replace('= 3', '= 4')), schemaText('x.ts', base));
  assert.equal(schemaText('x.ts', 'export const x = 1'), null);
});

test('interpolated or unparsed DDL fingerprints the whole file', () => {
  const interpolated = 'const t = ["a"]; const sql = t.map(n => `ALTER TABLE ${n} ADD c int`);';
  assert.equal(schemaText('x.ts', interpolated), interpolated);
  const regexHidden = 'const r = /`/; const sql = "CREATE TABLE a (id int)";';
  assert.equal(schemaText('x.ts', regexHidden), regexHidden);
  assert.equal(schemaText('m.sql', 'CREATE TABLE a (id int);\r\n'), 'CREATE TABLE a (id int);\n');
});

test('the lock covers only schema files that hold DDL', () => {
  const files = {
    'src/storage/database.ts': 'const sql = `CREATE TABLE a (id int)`',
    'src/storage/store.ts': 'export const x = 1',
    'src/coordinator/jobs.ts': 'const sql = `CREATE INDEX j ON jobs (state)`',
  };
  const lock = () => schemaLock(Object.keys(files), file => files[file], config);
  const before = lock();
  assert.deepEqual(Object.keys(before.files), ['src/storage/database.ts']);
  files['src/storage/store.ts'] = 'export const x = 2';
  assert.equal(lock().digest, before.digest);
  files['src/storage/database.ts'] = 'const sql = `CREATE TABLE a (id int, b int)`';
  assert.notEqual(lock().digest, before.digest);
});

test('managed purchase billing edits leave the lock stable but schema and grant edits change it', () => {
  const runtime = 'src/economy/managed-purchases.ts';
  const schema = 'src/economy/managed-purchases-schema.ts';
  const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const policy = JSON.parse(read('config/ddl-locations.json'));
  const lock = (file, edit) => schemaLock([runtime, schema], path => path === file ? edit(read(path)) : read(path), policy);
  const base = lock();
  assert.deepEqual(Object.keys(base.files), [schema]);
  assert.deepEqual(lock(runtime, source => source + '\nexport const limit = 10;'), base);
  assert.notDeepEqual(lock(schema, source => source.replace('notice TEXT', 'notice VARCHAR')), base);
  assert.notDeepEqual(lock(schema, source => source.replace('GRANT SELECT,INSERT,UPDATE', 'GRANT SELECT')), base);
});
