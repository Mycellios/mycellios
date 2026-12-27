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
  assert.equal(before.fingerprints.length, 1);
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
  assert.equal(base.fingerprints.length, 1);
  const moved = 'export const price = 1;\n' + read(schema) + '\nexport const limit = 10;';
  assert.deepEqual(schemaLock([runtime], () => moved, policy), base);
  assert.notDeepEqual(lock(schema, source => source.replace('0,62', '0,60')), base);
  assert.notDeepEqual(lock(schema, source => source.replace('fee_microunits IS', 'fee_microunits  IS')), base);
  assert.deepEqual(lock(runtime, source => source + '\nexport const limit = 10;'), base);
  assert.notDeepEqual(lock(schema, source => source.replace('notice TEXT', 'notice VARCHAR')), base);
  assert.notDeepEqual(lock(schema, source => source.replace('GRANT SELECT,INSERT,UPDATE', 'GRANT SELECT')), base);
});

test('moves preserve the complete lock, including when path sort order changes', () => {
  const first = 'const sql = `CREATE TABLE a (id int)`';
  const second = 'CREATE INDEX b ON a(id);';
  const lock = files => schemaLock(Object.keys(files), path => files[path], config);
  const base = lock({ 'src/storage/a.ts': first, 'src/storage/b.sql': second });
  const moved = { 'src/storage/z.ts': first, 'src/storage/b.sql': second };
  assert.deepEqual(lock(moved), base);
  assert.notDeepEqual(lock({ ...moved, 'src/storage/a.ts': first }), base);
  assert.notDeepEqual(lock({ 'src/storage/z.ts': first }), base);
  assert.notDeepEqual(lock({ ...moved, 'src/storage/z.ts': first.replace('int', 'bigint') }), base);
  assert.notDeepEqual(lock({ ...moved, 'src/storage/z.ts': 'const SCHEMA_VERSION = 4; ' + first }), base);
});

test('unrecognised role interpolation keeps the full file in scope', () => {
  const source = 'const runtimeRole = "guest"; const sql = `CREATE POLICY p ON t TO "${runtimeRole}"`;';
  assert.equal(schemaText('x.ts', source), source);
});

test('standalone grants and revocations are fingerprinted even without table changes', () => {
  const file = 'src/storage/access.ts';
  const lock = source => schemaLock([file], () => source, config);
  const schema = 'const sql = "CREATE TABLE jobs(id int)";';
  for (const statement of ['GRANT SELECT ON jobs TO reader', 'REVOKE ALL ON jobs FROM reader']) {
    const access = 'const access = "' + statement + '";';
    assert.notDeepEqual(lock(schema + access), lock(schema));
    assert.notDeepEqual(lock(access), lock(access.replace('reader', 'writer')));
  }
  const source = readFileSync(new URL('../src/storage/coordinator-instances.ts', import.meta.url), 'utf8');
  assert.notDeepEqual(lock(source), lock(source.replace('GRANT SELECT, INSERT', 'GRANT SELECT')));
});
