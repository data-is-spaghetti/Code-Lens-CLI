import { ProviderError } from '../providers/provider.js';
import { log } from './logger.js';

export interface RetryOptions {
  maxAttempts: number;
  baseDelayMs: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Decide whether an error is worth retrying. ProviderError carries an explicit
 * `retryable` flag (set from HTTP status); network-level errors (fetch throwing)
 * are treated as transient and retried.
 */
function isRetryable(err: unknown): boolean {
  if (err instanceof ProviderError) return err.retryable;
  // TypeError from fetch usually means a transient network failure.
  return err instanceof TypeError;
}

/**
 * Run `fn` with exponential backoff + jitter. Used to wrap remote LLM calls so
 * a single 429/5xx or dropped connection doesn't fail the whole review.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOptions,
  label = 'operation',
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err) || attempt === opts.maxAttempts) break;
      const backoff =
        opts.baseDelayMs * 2 ** (attempt - 1) + Math.random() * 100;
      log.warn(
        `${label} failed (attempt ${attempt}/${opts.maxAttempts}); ` +
          `retrying in ${Math.round(backoff)}ms`,
      );
      await sleep(backoff);
    }
  }
  throw lastErr;
}

/**
 * Try the primary, and if it exhausts its retries, run the fallback once.
 * This is the "retry-based fallback handling" layer: transient faults are
 * absorbed by withRetry, and a hard outage of the primary provider escalates
 * to a secondary provider instead of failing the run.
 */
export async function withFallback<T>(
  primary: () => Promise<T>,
  fallback: (() => Promise<T>) | undefined,
  opts: RetryOptions,
  label = 'operation',
): Promise<T> {
  try {
    return await withRetry(primary, opts, label);
  } catch (err) {
    if (!fallback) throw err;
    log.warn(`${label}: primary provider exhausted — switching to fallback`);
    return withRetry(fallback, opts, `${label} (fallback)`);
  }
}
