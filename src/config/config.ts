import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/** The single key that decides which backend the whole pipeline uses. */
export type ProviderName = 'ollama' | 'gemini' | 'mistral';

export interface ProviderConfig {
  model: string;
  embedModel: string;
  /** Where to read the API key from (env var name). Not needed for ollama. */
  apiKeyEnv?: string;
  baseUrl?: string;
}

export interface RagConfig {
  /** Approx. characters per code chunk before overlap. */
  chunkSize: number;
  /** Characters of overlap between adjacent chunks. */
  chunkOverlap: number;
  /** How many chunks the context agent retrieves per review. */
  topK: number;
  /** Glob-ish include/exclude for which files get indexed. */
  include: string[];
  exclude: string[];
}

export interface Config {
  /** THE swappable key. Change this one value to switch the entire pipeline. */
  provider: ProviderName;
  providers: Record<ProviderName, ProviderConfig>;
  /** Optional secondary provider the retry layer falls back to. */
  fallbackProvider?: ProviderName;
  rag: RagConfig;
  retry: {
    maxAttempts: number;
    baseDelayMs: number;
  };
  server: {
    port: number;
  };
}

export const DEFAULT_CONFIG: Config = {
  provider: 'ollama',
  fallbackProvider: undefined,
  providers: {
    ollama: {
      model: 'llama3.1',
      embedModel: 'nomic-embed-text',
      baseUrl: 'http://localhost:11434',
    },
    gemini: {
      model: 'gemini-1.5-flash',
      embedModel: 'text-embedding-004',
      apiKeyEnv: 'GEMINI_API_KEY',
    },
    mistral: {
      model: 'mistral-small-latest',
      embedModel: 'mistral-embed',
      apiKeyEnv: 'MISTRAL_API_KEY',
    },
  },
  rag: {
    chunkSize: 1200,
    chunkOverlap: 200,
    topK: 6,
    include: ['.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.java', '.rs'],
    exclude: ['node_modules', 'dist', '.git', 'build', 'coverage'],
  },
  retry: {
    maxAttempts: 3,
    baseDelayMs: 500,
  },
  server: {
    port: 4000,
  },
};

/**
 * Load config by merging a `codelens.config.json` (if present) over the
 * defaults. A shallow-with-known-nesting merge keeps it predictable.
 */
export async function loadConfig(cwd: string = process.cwd()): Promise<Config> {
  const path = resolve(cwd, 'codelens.config.json');
  if (!existsSync(path)) return DEFAULT_CONFIG;

  const raw = await readFile(path, 'utf8');
  const user = JSON.parse(raw) as Partial<Config>;

  return {
    ...DEFAULT_CONFIG,
    ...user,
    providers: { ...DEFAULT_CONFIG.providers, ...(user.providers ?? {}) },
    rag: { ...DEFAULT_CONFIG.rag, ...(user.rag ?? {}) },
    retry: { ...DEFAULT_CONFIG.retry, ...(user.retry ?? {}) },
    server: { ...DEFAULT_CONFIG.server, ...(user.server ?? {}) },
  };
}

/** Read and validate the API key for a provider, if it needs one. */
export function resolveApiKey(cfg: ProviderConfig): string {
  if (!cfg.apiKeyEnv) return '';
  const key = process.env[cfg.apiKeyEnv];
  if (!key) {
    throw new Error(
      `Missing API key: set the ${cfg.apiKeyEnv} environment variable.`,
    );
  }
  return key;
}
