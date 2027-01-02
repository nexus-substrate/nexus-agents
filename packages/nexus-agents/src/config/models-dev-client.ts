/**
 * HTTP client for models.dev catalog (#7072, #6625).
 *
 * Single source for fetching models.dev catalog with SSRF check, payload size limit,
 * and strict schema validation. Shared between `sync-models-dev.ts` and `model-drift-sources.ts`.
 *
 * @module config/models-dev-client
 */

import { parseRetryAfterHeader } from '../adapters/rate-limit-detector.js';
import { validateCatalogFetchUrl, validateCatalogPayloadSize } from './model-catalog-ssrf.js';
import { parseModelsDevCatalog, type ModelsDevCatalog } from './model-catalog-admission.js';

export const MODELS_DEV_URL = 'https://models.dev/api.json';
export const DEFAULT_FETCH_TIMEOUT_MS = 20_000;
export const MAX_CATALOG_ETAG_LENGTH = 256;

function checkContentLengthHeader(headers: Headers): void {
  const contentLength = headers.get('content-length');
  if (contentLength === null) return;
  const parsedBytes = parseInt(contentLength, 10);
  if (!Number.isFinite(parsedBytes)) return;
  const sizeCheck = validateCatalogPayloadSize(parsedBytes);
  if (!sizeCheck.ok) {
    throw new Error(`Catalog fetch rejected: ${sizeCheck.error}`);
  }
}

function parseRawCatalogJson(text: string): ModelsDevCatalog {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e: unknown) {
    throw new Error(
      `Catalog response is not valid JSON: ${e instanceof Error ? e.message : String(e)}`
    );
  }

  const parsed = parseModelsDevCatalog(raw);
  if (!parsed.ok) {
    throw new Error(`Catalog schema validation rejected input: ${parsed.error}`);
  }
  if (
    !Object.values(parsed.data).some((provider) => Object.keys(provider.models ?? {}).length > 0)
  ) {
    throw new Error('Catalog contains no models');
  }
  return parsed.data;
}

/** Fetch streams contain decompressed bytes. Content-Length alone cannot bound these. */
async function readCatalog(response: Response): Promise<string> {
  if (response.body === null) throw new Error('Missing catalog body');
  const stream: ReadableStream<Uint8Array> = response.body;
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let raw = '';
  try {
    checkContentLengthHeader(response.headers);
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return raw + decoder.decode();
      size += chunk.value.byteLength;
      const check = validateCatalogPayloadSize(size);
      if (!check.ok) throw new Error(`Catalog fetch rejected: ${check.error}`);
      raw += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

type CatalogUpdate =
  | { status: 200; catalog: ModelsDevCatalog; raw: string; etag?: string }
  | { status: 304 }
  | { status: 429 | 503; retryAfterMs: number | undefined };

/** Allow one bounded quoted opaque tag, including weak validators. */
function validator(value: string | null | undefined): string | undefined {
  return typeof value === 'string' &&
    value.length <= MAX_CATALOG_ETAG_LENGTH &&
    /^(?:W\/)?"[!#-~]*"$/u.test(value)
    ? value
    : undefined;
}

function shouldBackOff(response: Response): response is Response & { status: 429 | 503 } {
  return (
    response.status === 429 || (response.status === 503 && response.headers.has('retry-after'))
  );
}

async function resolveResponse(
  response: Response,
  sent: string | undefined
): Promise<CatalogUpdate> {
  const etag = validator(response.headers.get('etag'));
  if (response.status === 304 && sent !== undefined) {
    if (etag !== undefined && etag.replace(/^W\//u, '') !== sent.replace(/^W\//u, '')) {
      throw new Error('Catalog 304 validator mismatch');
    }
    return { status: 304 };
  }
  if (shouldBackOff(response)) {
    const delay = parseRetryAfterHeader(response.headers.get('retry-after'));
    return {
      status: response.status,
      retryAfterMs: Number.isSafeInteger(delay) ? delay : undefined,
    };
  }
  if (response.status !== 200)
    throw new Error(`models.dev returned HTTP ${String(response.status)}`);
  const raw = await readCatalog(response);
  return {
    status: 200,
    raw,
    catalog: parseRawCatalogJson(raw),
    ...(etag !== undefined && { etag }),
  };
}

async function requestCatalog(
  url: string,
  timeoutMs: number,
  etag?: string
): Promise<CatalogUpdate> {
  const urlCheck = validateCatalogFetchUrl(url);
  if (!urlCheck.ok) throw new Error(`SSRF check refused catalog URL: ${urlCheck.error}`);
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(urlCheck.url.toString(), {
      signal: controller.signal,
      redirect: 'error',
      ...(etag !== undefined && { headers: { 'If-None-Match': etag } }),
    });
    try {
      return await resolveResponse(response, etag);
    } finally {
      await response.body?.cancel();
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** Background refresh only. The caller owns retries and cached bytes. */
export function fetchCatalogUpdate(etag?: string): Promise<CatalogUpdate> {
  return requestCatalog(MODELS_DEV_URL, 5000, validator(etag));
}

/** The one-shot sync and drift callers require a complete body. */
export async function fetchCatalog(
  url: string = MODELS_DEV_URL,
  timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS
): Promise<ModelsDevCatalog> {
  const result = await requestCatalog(url, timeoutMs);
  if (result.status !== 200) throw new Error(`models.dev returned HTTP ${String(result.status)}`);
  return result.catalog;
}
