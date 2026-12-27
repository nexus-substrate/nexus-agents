/**
 * Research Registry CSV Import Command
 *
 * Bulk imports research entries from a CSV file into the registry.
 * Supports papers (added to papers.yaml) and sources (added to sources.yaml).
 *
 * CSV columns: title, url, type (paper|repo|tool|blog), topic, description
 *
 * @module cli/research-import-command
 * @see Issue #1599
 */

import * as fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { withRegistryWrite } from './research-registry-write.js';
import type { Result } from '../core/result.js';
import {
  loadPapersRegistry,
  readPapersRegistry,
  savePapersRegistry,
} from './research-helpers-io.js';
import type { PaperEntry } from './research-types.js';
import {
  loadSourcesRegistry,
  saveSourcesRegistry,
  type SourceEntry,
} from './research-helpers-sources-io.js';

// =============================================================================
// TYPES
// =============================================================================

/** Valid entry types in the CSV. */
export type CsvEntryType = 'paper' | 'repo' | 'tool' | 'blog';

const VALID_TYPES: readonly CsvEntryType[] = ['paper', 'repo', 'tool', 'blog'];

/** A single parsed CSV row. */
export interface CsvRow {
  readonly row?: number;
  readonly title: string;
  readonly url: string;
  readonly type: CsvEntryType;
  readonly topic: string;
  readonly description: string;
}

/** Import options. */
export interface ResearchImportOptions {
  readonly csvPath: string;
  readonly dryRun?: boolean;
  readonly rootDir?: string;
}

/** Per-row import outcome. */
export interface RowOutcome {
  readonly row: number;
  readonly title: string;
  readonly status: 'added' | 'skipped' | 'error';
  readonly reason?: string;
}

/** Import result summary. */
export interface ImportResult {
  readonly added: number;
  readonly skipped: number;
  readonly errors: number;
  readonly outcomes: readonly RowOutcome[];
  readonly message: string;
}

// =============================================================================
// CSV PARSING
// =============================================================================

/**
 * Parse a single CSV line with basic quote handling.
 * Handles double-quoted fields containing commas.
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        const next = line[i + 1];
        if (next === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/** Validate a URL string (basic check). */
function isValidUrl(value: string): boolean {
  return /^https?:\/\//.test(value) && URL.canParse(value);
}

/** Validate entry type. */
function isValidType(value: string): value is CsvEntryType {
  return (VALID_TYPES as readonly string[]).includes(value);
}

/** Validate a single CSV data row. Returns a CsvRow or an error string. */
function validateRow(
  fields: string[],
  colIndex: Record<string, number>,
  rowNum: number
): CsvRow | string {
  const title = fields[colIndex['title'] as number] ?? '';
  const url = fields[colIndex['url'] as number] ?? '';
  const rawType = (fields[colIndex['type'] as number] ?? '').toLowerCase();
  const topic = fields[colIndex['topic'] as number] ?? '';
  const description = fields[colIndex['description'] as number] ?? '';

  if (title === '') return `Row ${String(rowNum)}: missing title`;
  if (!isValidUrl(url)) return `Row ${String(rowNum)}: invalid URL "${url}"`;
  if (!isValidType(rawType)) {
    return `Row ${String(rowNum)}: invalid type "${rawType}" (expected: ${VALID_TYPES.join(', ')})`;
  }
  if (topic === '') return `Row ${String(rowNum)}: missing topic`;
  return { title, url, type: rawType, topic, description };
}

/** Parse and validate CSV header. Returns column index map or error. */
function parseHeader(headerLine: string): Result<Record<string, number>, { message: string }> {
  const header = parseCsvLine(headerLine).map((h) => h.toLowerCase());
  if (new Set(header).size !== header.length)
    return { ok: false, error: { message: 'Duplicate CSV columns' } };
  const required = ['title', 'url', 'type', 'topic', 'description'];
  const missing = required.filter((col) => !header.includes(col));
  if (missing.length > 0) {
    return { ok: false, error: { message: `Missing CSV columns: ${missing.join(', ')}` } };
  }
  const colIndex = Object.fromEntries(required.map((col) => [col, header.indexOf(col)]));
  return { ok: true, value: colIndex };
}

/**
 * Parse CSV content into validated rows.
 * First line must be header: title,url,type,topic,description
 */
export function parseCsvContent(content: string): Result<CsvRow[], { message: string }> {
  const parsed = parseBatch(content);
  if (!parsed.ok) return parsed;
  return { ok: true, value: parsed.value.rows.map(({ row: _row, ...entry }) => entry) };
}

/** Assemble logical records before parsing fields. Escaped quote pairs preserve parity. */
function csvRecords(content: string): { text: string; number: number; closed: boolean }[] {
  const records: { text: string; number: number; closed: boolean }[] = [];
  let start = 1;
  let quoted = false;
  const pending: string[] = [];
  for (const [index, text] of content.split(/\r?\n/).entries()) {
    pending.push(text);
    for (const ch of text) if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    const record = pending.join('\n');
    if (record.trim() !== '') records.push({ text: record, number: start, closed: true });
    start = index + 2;
    pending.length = 0;
  }
  if (quoted) records.push({ text: pending.join('\n'), number: start, closed: false });
  return records;
}

function validateRecord(
  line: { closed: boolean; number: number },
  fields: string[],
  width: number,
  columns: Record<string, number>
): CsvRow | string {
  if (!line.closed || fields.length !== width) {
    return `Row ${String(line.number)}: unclosed quote or wrong column count`;
  }
  return validateRow(fields, columns, line.number);
}

function parseBatch(
  content: string
): Result<{ rows: CsvRow[]; errors: RowOutcome[] }, { message: string }> {
  const lines = csvRecords(content);
  if (lines.length < 2) {
    return {
      ok: false,
      error: { message: 'CSV must have a header row and at least one data row' },
    };
  }

  const header = lines[0];
  if (header?.closed !== true) return { ok: false, error: { message: 'Missing header' } };
  const headerResult = parseHeader(header.text);
  if (!headerResult.ok) return headerResult;

  const width = parseCsvLine(header.text).length;
  const rows: CsvRow[] = [];
  const errors: RowOutcome[] = [];

  for (const line of lines.slice(1)) {
    const fields = parseCsvLine(line.text);
    const result = validateRecord(line, fields, width, headerResult.value);
    if (typeof result === 'string') {
      errors.push({
        row: line.number,
        title: fields[headerResult.value['title'] as number] ?? '',
        status: 'error',
        reason: result,
      });
    } else {
      rows.push({ ...result, row: line.number });
    }
  }

  if (rows.length === 0) {
    return { ok: false, error: { message: errors.map((error) => error.reason).join('\n') } };
  }

  return { ok: true, value: { rows, errors } };
}

// =============================================================================
// REGISTRY OPERATIONS
// =============================================================================

/** Generate a URL-safe ID from a title. */
export function generateIdFromTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}

/** Map CSV type to sources.yaml type. */
function mapToSourceType(csvType: CsvEntryType): SourceEntry['type'] {
  switch (csvType) {
    case 'repo':
      return 'open_source_repo';
    case 'tool':
      return 'code_analysis';
    case 'blog':
      return 'research_blog';
    default:
      return 'code_analysis';
  }
}

/**
 * Execute the CSV import into the research registry.
 */
export async function executeImport(options: ResearchImportOptions): Promise<ImportResult> {
  const csvPath = resolve(options.csvPath);

  let content: string;
  try {
    content = await fs.readFile(csvPath, 'utf-8');
  } catch {
    return buildResult(
      [],
      [{ row: 0, title: '', status: 'error', reason: `Cannot read file: ${csvPath}` }]
    );
  }

  const parseResult = parseBatch(content);
  if (!parseResult.ok) {
    return buildResult(
      [],
      [{ row: 0, title: '', status: 'error', reason: parseResult.error.message }]
    );
  }

  const { rows, errors: outcomes } = parseResult.value;
  const rootDir = options.rootDir;

  // Separate papers from sources
  const paperRows = rows.filter((r) => r.type === 'paper');
  const sourceRows = rows.filter((r) => r.type !== 'paper');

  const dryRun = options.dryRun === true;
  const processRows = async (): Promise<void> => {
    if (paperRows.length > 0) await processPaperRows(paperRows, outcomes, dryRun, rootDir);
    if (sourceRows.length > 0) await processSourceRows(sourceRows, outcomes, dryRun, rootDir);
  };
  try {
    if (dryRun) await processRows();
    else await withRegistryWrite(rootDir, processRows);
  } catch {
    for (const row of rows) {
      if (!outcomes.some((outcome) => outcome.row === row.row)) {
        outcomes.push({
          row: row.row ?? 0,
          title: row.title,
          status: 'error',
          reason: 'Registry write failed',
        });
      }
    }
  }

  return buildResult(rows, outcomes);
}

/** Build a PaperEntry from a CSV row. */
function buildPaperEntry(row: CsvRow): PaperEntry {
  return {
    title: row.title,
    url: row.url,
    source: 'preprint' as const,
    arxiv_id: '',
    publication_date: '',
    venue: null,
    reviewed_date: '',
    reviewed_in: '',
    topics: [row.topic],
    summary: row.description,
    relevance: 'medium' as const,
    implementation_status: 'not-started' as const,
    tags: [],
    authors: [],
    key_findings: [],
    techniques_extracted: [],
    related_issues: [],
  };
}

/** Stage each registry independently and count additions only after a successful save. */
async function stageRows<T>(
  rows: readonly CsvRow[],
  outcomes: RowOutcome[],
  registry: {
    existing: Record<string, T>;
    urls: Set<string>;
    titles: Set<string>;
    build: (row: CsvRow) => T;
    save: (entries: Record<string, T>) => Promise<Result<void, { message: string }>>;
    dryRun: boolean;
  }
): Promise<void> {
  const { existing, urls, titles, build, save, dryRun } = registry;
  const entries = { ...existing };
  const pending: CsvRow[] = [];
  for (const row of rows) {
    const id = generateIdFromTitle(row.title);
    const title = row.title.toLowerCase();
    const base = { row: row.row ?? 0, title: row.title };
    if (urls.has(row.url) || titles.has(title)) {
      outcomes.push({ ...base, status: 'skipped', reason: 'Already exists' });
    } else if (id === '' || Object.hasOwn(entries, id)) {
      outcomes.push({ ...base, status: 'error', reason: 'Empty or conflicting registry ID' });
    } else {
      entries[id] = build(row);
      urls.add(row.url);
      if (row.type === 'paper') titles.add(title);
      pending.push(row);
    }
  }
  await commitRows(pending, outcomes, () => save(entries), dryRun);
}

async function commitRows(
  pending: readonly CsvRow[],
  outcomes: RowOutcome[],
  save: () => Promise<Result<void, { message: string }>>,
  dryRun: boolean
): Promise<void> {
  if (pending.length === 0) return;
  const saved = dryRun ? undefined : await save();
  for (const row of pending) {
    const base = { row: row.row ?? 0, title: row.title };
    outcomes.push(
      saved?.ok === false
        ? { ...base, status: 'error', reason: saved.error.message }
        : { ...base, status: 'added' }
    );
  }
}

async function processPaperRows(
  rows: readonly CsvRow[],
  outcomes: RowOutcome[],
  dryRun: boolean,
  rootDir?: string
): Promise<void> {
  const result = await (dryRun ? readPapersRegistry(rootDir) : loadPapersRegistry(rootDir));
  if (!result.ok) {
    reportLoadFailure(rows, outcomes, result.error.message);
    return;
  }
  const registry = result.value;
  const papers = Object.values(registry.papers);
  await stageRows(rows, outcomes, {
    existing: registry.papers,
    urls: new Set(papers.map((p) => p.url)),
    titles: new Set(papers.map((p) => p.title.toLowerCase())),
    build: buildPaperEntry,
    save: (entries) => savePapersRegistry({ ...registry, papers: entries }, rootDir),
    dryRun,
  });
}

function reportLoadFailure(rows: readonly CsvRow[], outcomes: RowOutcome[], reason: string): void {
  for (const row of rows)
    outcomes.push({ row: row.row ?? 0, title: row.title, status: 'error', reason });
}

async function processSourceRows(
  rows: readonly CsvRow[],
  outcomes: RowOutcome[],
  dryRun: boolean,
  rootDir?: string
): Promise<void> {
  const result = await loadSourcesRegistry(rootDir);
  if (!result.ok) {
    reportLoadFailure(rows, outcomes, result.error.message);
    return;
  }
  const registry = result.value;
  const urls = new Set(Object.values(registry.sources).map((s) => s.url));
  await stageRows<SourceEntry>(rows, outcomes, {
    existing: registry.sources,
    urls,
    titles: new Set(),
    build: (row) => ({
      name: row.title,
      type: mapToSourceType(row.type),
      url: row.url,
      topics: [row.topic],
    }),
    save: (entries) => saveSourcesRegistry({ ...registry, sources: entries }, rootDir),
    dryRun,
  });
}

/** Build final import result from outcomes. */
function buildResult(_rows: readonly CsvRow[], outcomes: readonly RowOutcome[]): ImportResult {
  const ordered = [...outcomes].sort((a, b) => a.row - b.row);
  const added = outcomes.filter((o) => o.status === 'added').length;
  const skipped = outcomes.filter((o) => o.status === 'skipped').length;
  const errors = outcomes.filter((o) => o.status === 'error').length;

  const lines: string[] = [
    `Import complete: ${String(added)} added, ${String(skipped)} skipped, ${String(errors)} errors`,
  ];
  for (const o of ordered) {
    const suffix = o.reason !== undefined ? ` (${o.reason})` : '';
    lines.push(`  [${o.status}] ${o.title}${suffix}`);
  }

  return { added, skipped, errors, outcomes: ordered, message: lines.join('\n') };
}

// =============================================================================
// CLI HANDLER
// =============================================================================

/**
 * Handle the `research import <csv-file>` subcommand.
 */
export async function handleImportCommand(
  args: string[],
  options: Record<string, unknown>
): Promise<string> {
  const csvPath = args[0];
  if (csvPath === undefined || csvPath === '') {
    return 'Error: CSV file path is required. Usage: nexus-agents research import <csv-file> [--dry-run]';
  }

  const dryRun = options['dryRun'] === true;
  const result = await executeImport({ csvPath, dryRun });

  const message = dryRun ? `[DRY RUN] ${result.message}` : result.message;
  return result.errors > 0 ? `Error: ${message}` : message;
}
