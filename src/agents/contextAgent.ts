import { readFile } from 'node:fs/promises';
import { readdirSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

import { Config } from '../config/config.js';
import { AIProvider } from '../providers/provider.js';
import { chunkFile } from '../rag/chunker.js';
import { ScoredChunk, VectorStore } from '../rag/vectorStore.js';
import { FileDiff } from '../git/diff.js';
import { withFallback } from '../utils/retry.js';
import { log } from '../utils/logger.js';

/**
 * The CONTEXT AGENT.
 *
 * Stage 1 of the pipeline. Its job is to build a retrieval index (RAG) over the
 * whole codebase so that, later, the review agent never reasons about a diff in
 * isolation — it always sees the surrounding/related code the change touches.
 *
 * Responsibilities:
 *   1. Walk the repo, respecting include/exclude rules.
 *   2. Chunk every file into overlapping windows.
 *   3. Embed those chunks (via whichever provider config selects) and store
 *      them in the vector store.
 *   4. On demand, retrieve the top-k chunks relevant to a given diff.
 */
export class ContextAgent {
  private store = new VectorStore();

  constructor(
    private readonly cfg: Config,
    private readonly provider: AIProvider,
    private readonly fallback?: AIProvider,
  ) {}

  get indexedChunks(): number {
    return this.store.size;
  }

  /** Build the embedding index over the repository. */
  async index(repoPath: string): Promise<void> {
    const files = this.walk(repoPath);
    log.info(`context agent: indexing ${files.length} files`);

    for (const file of files) {
      let contents: string;
      try {
        contents = await readFile(file, 'utf8');
      } catch {
        continue; // skip unreadable/binary files
      }
      const rel = relative(repoPath, file);
      const chunks = chunkFile(
        rel,
        contents,
        this.cfg.rag.chunkSize,
        this.cfg.rag.chunkOverlap,
      );
      if (chunks.length === 0) continue;

      // Embed this file's chunks in one batched, retried call.
      const { vectors } = await withFallback(
        () => this.provider.embed({ input: chunks.map((c) => c.text) }),
        this.fallback
          ? () => this.fallback!.embed({ input: chunks.map((c) => c.text) })
          : undefined,
        this.cfg.retry,
        `embed ${rel}`,
      );
      chunks.forEach((c, i) => this.store.add(c, vectors[i]));
    }
    log.info(`context agent: ${this.store.size} chunks embedded`);
  }

  /**
   * Retrieve context relevant to a single changed file. We build the query from
   * the diff's patch text — the lines that actually changed — so retrieval is
   * anchored to the edit, not the whole file.
   */
  async retrieveFor(diff: FileDiff): Promise<ScoredChunk[]> {
    if (this.store.size === 0) return [];
    const query = `${diff.filePath}\n${diff.patch}`;
    const { vectors } = await withFallback(
      () => this.provider.embed({ input: [query] }),
      this.fallback ? () => this.fallback!.embed({ input: [query] }) : undefined,
      this.cfg.retry,
      `embed query for ${diff.filePath}`,
    );
    return this.store.search(vectors[0], this.cfg.rag.topK);
  }

  /** Recursively list indexable files, honoring include/exclude config. */
  private walk(dir: string, root = dir, acc: string[] = []): string[] {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return acc;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      const rel = relative(root, full);
      if (this.cfg.rag.exclude.some((ex) => rel.split('/').includes(ex))) {
        continue;
      }
      const st = statSync(full);
      if (st.isDirectory()) {
        this.walk(full, root, acc);
      } else if (this.cfg.rag.include.includes(extname(full))) {
        acc.push(full);
      }
    }
    return acc;
  }
}
