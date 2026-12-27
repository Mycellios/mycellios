#!/usr/bin/env node
// Database schema statements (DDL) outside the coordinator's declared schema paths fail CI.
// Nucleus skips the pre-deploy database copy when a release changes neither those paths nor
// the schema lock, so DDL anywhere else could reach production without that copy.
// config/coordinator-schema.lock.json fingerprints the schema SQL inside those paths: it changes
// only when that SQL changes, so Nucleus can watch that one file. Regenerate with --write-lock.
// See config/ddl-locations.json.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DDL = /\b(?:create|alter|drop)\s+(?:or\s+replace\s+)?(?:unique\s+)?(?:table|index|type|extension|schema|trigger|function|view|policy|sequence)\b/i;
const SOURCE = /\.(?:[cm]?[jt]sx?|sql|py)$/;
const SCRIPT = /\.[cm]?[jt]sx?$/;
export const LOCK_PATH = 'config/coordinator-schema.lock.json';

const under = (file, prefixes) => prefixes.some(prefix => (prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix));

/** Files whose content holds DDL but whose path is neither a schema path nor ignored. */
export function misplacedDdl(files, read, config) {
  return files
    .filter(file => SOURCE.test(file) && !under(file, config.schemaPaths) && !under(file, config.ignoredPaths))
    .filter(file => DDL.test(read(file)))
    .sort();
}

/** String and template literals of a JavaScript/TypeScript source, comments skipped. */
export function stringLiterals(source) {
  const literals = [];
  let i = 0;
  const readQuoted = quote => {
    const start = i++;
    while (i < source.length && source[i] !== quote && source[i] !== '\n') i += source[i] === '\\' ? 2 : 1;
    i++;
    return source.slice(start, i);
  };
  const readTemplate = () => {
    const start = i++;
    while (i < source.length && source[i] !== '`') {
      if (source[i] === '\\') { i += 2; continue; }
      if (source[i] === '$' && source[i + 1] === '{') {
        i += 2;
        let depth = 1;
        while (i < source.length && depth > 0) {
          const c = source[i];
          if (c === '{') depth++;
          else if (c === '}') depth--;
          else if (c === '`') { readTemplate(); continue; }
          else if (c === '"' || c === "'") { readQuoted(c); continue; }
          i++;
        }
        continue;
      }
      i++;
    }
    i++;
    return source.slice(start, i);
  };
  while (i < source.length) {
    const c = source[i];
    if (c === '/' && source[i + 1] === '/') { while (i < source.length && source[i] !== '\n') i++; }
    else if (c === '/' && source[i + 1] === '*') { const end = source.indexOf('*/', i + 2); i = end < 0 ? source.length : end + 2; }
    else if (c === '"' || c === "'" || c === '`') {
      const literal = c === '`' ? readTemplate() : readQuoted(c);
      // An unterminated literal means a regex or other syntax was misread as a quote.
      if (literal.length < 2 || literal.at(-1) !== c) literals.unparsed = true;
      literals.push(literal);
    } else i++;
  }
  return literals;
}

const sha256 = text => createHash('sha256').update(text).digest('hex');
// Include standalone privilege statements in schema files without matching
// ordinary references to credit grants elsewhere in the repository.
const privilege = /\b(?:grant|revoke)\s+(?:all|select|insert|update|delete|truncate|references|trigger|create|connect|temporary|temp|execute|usage|set|alter\s+system|maintain|grant\s+option\s+for)\b/i;
const schemaStatement = new RegExp(DDL.source + '|' + privilege.source, 'i');
const ddlCount = text => (text.match(new RegExp(schemaStatement.source, 'gi')) ?? []).length;

// A role parameter validated inside the same function has no dependency on the
// surrounding billing code. Fingerprint the entire function, including its guard.
// Any other interpolation or additional computation retains the full-file fallback.
function roleGrantSource(text, literal) {
  if (!literal.includes('${runtimeRole}') || literal.replaceAll('${runtimeRole}', '').includes('${')) return null;
  const start = text.indexOf(literal);
  if (start !== text.lastIndexOf(literal)) return null;
  const guard = '  if (!/^[a-z_][a-z_0-9]{0,62}$/.test(runtimeRole)) throw new Error("managed_runtime_role_invalid");';
  const prefix = [
    'export function managedPurchasesAccessSchemaSql(runtimeRole: string): string {',
    guard,
    '  return ',
  ].join('\n');
  if (!text.slice(0, start).endsWith(prefix)) return null;
  const end = start + literal.length;
  if (!text.startsWith(';\n}', end)) return null;
  return text.slice(start - prefix.length, end + 3);
}

/**
 * The schema text of one file, or null when it holds no DDL. In scripts this is only the
 * literals that contain DDL, whitespace-normalised, so code and comment edits leave it unchanged.
 * The whole file counts instead when a DDL literal interpolates values (table lists, roles and
 * the code that builds them can change the SQL) or when some DDL sits outside the literals found.
 */
export function schemaText(file, content) {
  const text = content.replace(/\r\n/g, '\n');
  const total = ddlCount(text);
  if (total === 0) return null;
  if (!SCRIPT.test(file)) return text;
  const literals = stringLiterals(text);
  const ddlLiterals = literals.filter(literal => schemaStatement.test(literal));
  const covered = ddlLiterals.reduce((sum, literal) => sum + ddlCount(literal), 0);
  if (literals.unparsed || covered !== total) return text;
  const dynamic = ddlLiterals.some(literal => literal.includes('${'));
  const parts = ddlLiterals.map(literal => literal.includes('${')
    ? roleGrantSource(text, literal)
    : dynamic ? literal : literal.replace(/\s+/g, ' ').trim());
  if (parts.includes(null)) return text;
  // A schema version bump runs data migrations and makes the owner migrate even without new DDL.
  const versions = text.match(/\b\w*SCHEMA_VERSION\s*=\s*\d+/g) ?? [];
  return [...versions, ...parts].join('\n');
}

/** The lock content for the schema paths' current files. */
export function schemaLock(files, read, config) {
  const fingerprints = files
    .filter(file => SOURCE.test(file) && under(file, config.schemaPaths) && !under(file, config.ignoredPaths))
    .flatMap(file => {
      const text = schemaText(file, read(file));
      return text === null ? [] : [sha256(text)];
    })
    // The worker compares the entire lock file. Keep duplicates, never paths.
    .sort();
  return {
    description: 'Fingerprint of the coordinator schema SQL in config/ddl-locations.json schemaPaths. Generated by `node scripts/verify-ddl-locations.mjs --write-lock`; CI fails when it is stale. Nucleus copies the coordinator database before a release only when this file changes.',
    digest: sha256(fingerprints.join('\n')),
    fingerprints,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(readFileSync('config/ddl-locations.json', 'utf8'));
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  const read = file => {
    try { return readFileSync(file, 'utf8'); } catch { return ''; }
  };
  const found = misplacedDdl(files, read, config);
  if (found.length) {
    console.error(`Database schema statements outside config/ddl-locations.json schemaPaths:\n- ${found.join('\n- ')}\n` +
      'Move them under a schema path, or add the path there and to the coordinator migrationPaths in Nucleus in the same change. Test fixtures belong in ignoredPaths.');
    process.exit(1);
  }
  const lock = `${JSON.stringify(schemaLock(files, read, config), null, 2)}\n`;
  if (process.argv.includes('--write-lock')) {
    writeFileSync(LOCK_PATH, lock);
    console.log(`Wrote ${LOCK_PATH}`);
  } else if (read(LOCK_PATH).replace(/\r\n/g, '\n') !== lock) {
    console.error(`${LOCK_PATH} does not match the coordinator schema SQL. Run \`node scripts/verify-ddl-locations.mjs --write-lock\` and commit it; Nucleus copies the database before deploying a schema change.`);
    process.exit(1);
  }
  console.log(`DDL only in declared schema paths (${config.schemaPaths.join(', ')}); ${LOCK_PATH} is current`);
}
