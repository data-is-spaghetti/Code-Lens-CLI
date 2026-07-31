import { Config } from '../config/config.js';
import { createProvider } from '../providers/factory.js';
import { ContextAgent } from '../agents/contextAgent.js';
import { ReviewAgent } from '../agents/reviewAgent.js';
import { getDiff } from '../git/diff.js';
import { initialState, PipelineEvent, PipelineState } from './state.js';
import { log } from '../utils/logger.js';

export interface RunOptions {
  repoPath: string;
  range?: string;
}

/**
 * The ORCHESTRATOR.
 *
 * Owns the end-to-end, multi-stage flow and the state that travels through it:
 *
 *   indexing  -> context agent embeds the codebase
 *   diffing   -> git diff is extracted and split per file
 *   retrieving-> context agent retrieves top-k context for each changed file
 *   reviewing -> review agent streams a grounded review
 *
 * It is implemented as an async generator of PipelineEvents. That single design
 * choice is what lets both the CLI and the SSE server consume the exact same
 * run: the CLI writes tokens to stdout, the server forwards them as SSE — the
 * orchestrator doesn't know or care which.
 */
export class Orchestrator {
  private readonly contextAgent: ContextAgent;
  private readonly reviewAgent: ReviewAgent;
  readonly state: PipelineState;

  constructor(cfg: Config, opts: RunOptions) {
    const provider = createProvider(cfg);
    const fallback = cfg.fallbackProvider
      ? createProvider(cfg, cfg.fallbackProvider)
      : undefined;

    log.info(
      `provider=${cfg.provider}` +
        (cfg.fallbackProvider ? ` fallback=${cfg.fallbackProvider}` : ''),
    );

    this.contextAgent = new ContextAgent(cfg, provider, fallback);
    this.reviewAgent = new ReviewAgent(provider);
    this.state = initialState(opts.repoPath, opts.range);
  }

  async *run(): AsyncGenerator<PipelineEvent> {
    const s = this.state;
    try {
      // Stage 1 — index the codebase (context agent / RAG).
      s.stage = 'indexing';
      yield { type: 'stage', stage: 'indexing', detail: 'building RAG index' };
      await this.contextAgent.index(s.repoPath);
      s.indexedChunks = this.contextAgent.indexedChunks;

      // Stage 2 — extract the diff under review.
      s.stage = 'diffing';
      yield { type: 'stage', stage: 'diffing', detail: 'reading git diff' };
      const diff = await getDiff(s.repoPath, s.range);
      s.diffs = diff.files;
      if (s.diffs.length === 0) {
        s.stage = 'done';
        yield { type: 'done', review: '_No changes to review._' };
        return;
      }
      yield {
        type: 'stage',
        stage: 'diffing',
        detail: `${s.diffs.length} changed file(s) in ${diff.range}`,
      };

      // Stage 3 — retrieve supporting context per changed file.
      s.stage = 'retrieving';
      yield { type: 'stage', stage: 'retrieving', detail: 'gathering context' };
      for (const file of s.diffs) {
        const ctx = await this.contextAgent.retrieveFor(file);
        s.contextByFile.set(file.filePath, ctx);
      }

      // Stage 4 — stream the grounded review.
      s.stage = 'reviewing';
      yield { type: 'stage', stage: 'reviewing', detail: 'generating review' };
      for await (const chunk of this.reviewAgent.review(
        s.diffs,
        s.contextByFile,
      )) {
        if (chunk.token) {
          s.review += chunk.token;
          yield { type: 'token', token: chunk.token };
        }
        if (chunk.done) break;
      }

      s.stage = 'done';
      yield { type: 'done', review: s.review };
    } catch (err) {
      s.stage = 'error';
      s.error = err instanceof Error ? err.message : String(err);
      yield { type: 'error', message: s.error };
    }
  }
}
