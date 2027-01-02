/**
 * Research Sources Registry I/O
 *
 * Functions for loading, saving, and querying the sources.yaml registry.
 *
 * @module cli/research-helpers-sources-io
 * (Source: Research System Enhancement - Phase 3)
 */

import * as fs from 'node:fs/promises';
import { z } from 'zod';
import * as path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { Result } from '../core/result.js';
import { REGISTRY_PATH, getProjectRoot } from './research-helpers-io.js';
import { resolveInsideRoot } from '../security/safe-path.js';
import { replaceRegistry, withRegistryWrite } from './research-registry-write.js';
import { getErrorMessage } from '../core/index.js';

// =============================================================================
// TYPES
// =============================================================================

const sourceRegistryShape = z.object({
  schema_version: z.string(),
  sources: z.record(z.string(), z.object({ url: z.string() })),
});

/** Sources registry file name. */
const SOURCES_FILE = 'sources.yaml';

/** Source entry in sources.yaml. Aligned with ResearchSource schema. */
export interface SourceEntry {
  readonly name: string;
  readonly type:
    'product_docs' | 'specification' | 'research_blog' | 'code_analysis' | 'open_source_repo';
  readonly url: string;
  readonly vendor?: string;
  readonly topics?: readonly string[];
  readonly tags?: readonly string[];
  readonly reviewed_date?: string;
  readonly reviewed_in?: string | null;
  readonly key_info?: readonly string[];
  readonly quality_signals?: {
    readonly stars_at_review?: number;
    readonly language?: string;
    readonly has_tests?: boolean;
    readonly has_docs?: boolean;
    readonly has_paper?: boolean;
    readonly arxiv_id?: string;
  };
  readonly techniques_extracted?: readonly string[];
  readonly verdict?: 'adopted' | 'partially_adopted' | 'rejected' | 'monitoring' | 'planned';
  readonly verdict_notes?: string;
  readonly quality_score?: number;
  readonly evidence_tier?: 'high' | 'medium' | 'low';
}

/** Sources registry structure. */
export interface SourcesRegistry {
  readonly schema_version: string;
  readonly sources: Record<string, SourceEntry>;
}

/** Error for sources I/O operations. */
export interface SourcesIOError {
  readonly code: 'NOT_FOUND' | 'PARSE_ERROR' | 'WRITE_ERROR' | 'PATH_TRAVERSAL' | 'CONFLICT';
  readonly message: string;
}

// =============================================================================
// VALIDATION
// =============================================================================

/** Validates a file path is within allowed root. */
function validatePath(
  constructedPath: string,
  allowedRoot: string
): Result<string, SourcesIOError> {
  const resolved = resolveInsideRoot(constructedPath, allowedRoot);
  if (resolved === null) {
    const root = path.resolve(allowedRoot);
    return {
      ok: false,
      error: {
        code: 'PATH_TRAVERSAL',
        message: `Path ${path.resolve(constructedPath)} is outside ${root}`,
      },
    };
  }
  return { ok: true, value: resolved };
}

// =============================================================================
// LOAD / SAVE
// =============================================================================

/**
 * Load the sources registry from disk.
 *
 * @param rootDir - Optional root directory override
 * @returns Result containing the sources registry
 */
export async function loadSourcesRegistry(
  rootDir?: string
): Promise<Result<SourcesRegistry, SourcesIOError>> {
  const root = rootDir ?? getProjectRoot();
  const filePath = path.join(root, REGISTRY_PATH, SOURCES_FILE);
  const pathResult = validatePath(filePath, root);
  if (!pathResult.ok) return pathResult;

  try {
    const content = await fs.readFile(pathResult.value, 'utf-8');
    const parsed: unknown = parseYaml(content);
    if (!sourceRegistryShape.safeParse(parsed).success) {
      return { ok: false, error: { code: 'PARSE_ERROR', message: 'Invalid sources registry' } };
    }
    return { ok: true, value: parsed as SourcesRegistry };
  } catch (error: unknown) {
    const code =
      error instanceof Error && 'code' in error ? (error as { code?: string }).code : undefined;
    if (code === 'ENOENT') {
      // Return empty registry if file doesn't exist
      return {
        ok: true,
        value: { schema_version: '1.0', sources: {} },
      };
    }
    return {
      ok: false,
      error: {
        code: 'PARSE_ERROR',
        message: `Failed to load sources: ${getErrorMessage(error)}`,
      },
    };
  }
}

/**
 * Save the sources registry to disk.
 *
 * @param registry - Sources registry to save
 * @param rootDir - Optional root directory override
 * @returns Result indicating success or failure
 */
export async function saveSourcesRegistry(
  registry: SourcesRegistry,
  rootDir?: string
): Promise<Result<void, SourcesIOError>> {
  const root = rootDir ?? getProjectRoot();
  const filePath = path.join(root, REGISTRY_PATH, SOURCES_FILE);
  const pathResult = validatePath(filePath, root);
  if (!pathResult.ok) return pathResult;

  try {
    const yaml = stringifyYaml(registry, { indent: 2 });
    await replaceRegistry(pathResult.value, yaml);
    return { ok: true, value: undefined };
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'WRITE_ERROR',
        message: `Failed to save sources: ${getErrorMessage(error)}`,
      },
    };
  }
}

/**
 * Check if a source already exists in the registry.
 *
 * @param url - Source URL to check
 * @param rootDir - Optional root directory override
 * @returns true if source exists
 */
export async function sourceExistsInRegistry(url: string, rootDir?: string): Promise<boolean> {
  const result = await loadSourcesRegistry(rootDir);
  if (!result.ok) return false;

  return Object.values(result.value.sources).some((s) => s.url === url);
}

/**
 * Add a source to the registry.
 *
 * @param id - Source identifier
 * @param entry - Source entry to add
 * @param rootDir - Optional root directory override
 * @returns Result indicating success or failure
 */
export async function addSourceToRegistry(
  id: string,
  entry: SourceEntry,
  rootDir?: string
): Promise<Result<void, SourcesIOError>> {
  return writeSource(id, entry, rootDir, false);
}

/** Intake must never replace an existing record, even for a matching URL. */
export async function insertSourceToRegistry(
  id: string,
  entry: SourceEntry,
  rootDir?: string
): Promise<Result<void, SourcesIOError>> {
  return writeSource(id, entry, rootDir, true);
}

async function writeSource(
  id: string,
  entry: SourceEntry,
  rootDir: string | undefined,
  insertOnly: boolean
): Promise<Result<void, SourcesIOError>> {
  try {
    return await withRegistryWrite(rootDir, async () => {
      const loaded = await loadSourcesRegistry(rootDir);
      if (!loaded.ok) return loaded;
      const registry = loaded.value;
      const existing = registry.sources[id];
      const duplicate = Object.entries(registry.sources).some(
        ([key, source]) => key !== id && source.url === entry.url
      );
      if (
        id.trim() === '' ||
        duplicate ||
        (existing !== undefined && (insertOnly || existing.url !== entry.url))
      ) {
        return {
          ok: false,
          error: { code: 'CONFLICT', message: 'Source ID or URL already belongs to another entry' },
        };
      }
      return saveSourcesRegistry(
        { ...registry, sources: { ...registry.sources, [id]: entry } },
        rootDir
      );
    });
  } catch (error) {
    return { ok: false, error: { code: 'WRITE_ERROR', message: getErrorMessage(error) } };
  }
}
