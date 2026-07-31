import { AIProvider, GenerateChunk } from '../providers/provider.js';
import { FileDiff } from '../git/diff.js';
import { ScoredChunk } from '../rag/vectorStore.js';

const SYSTEM_PROMPT = `You are a senior software engineer performing a careful code review.
You are given a set of git diffs and, for each changed file, relevant context
retrieved from elsewhere in the codebase. Review the CHANGES, using the context
only to understand intent and catch cross-file issues.

For each file, comment on: correctness and likely bugs, edge cases, security and
input handling, performance, readability, and consistency with the surrounding
code. Be specific and reference line ranges where useful. Prefer a small number
of high-value comments over many trivial ones. End with a short overall verdict
(approve / approve-with-nits / request-changes) and the single most important
fix. Use concise Markdown.`;

/**
 * The REVIEW AGENT.
 *
 * Stage 4 of the pipeline. It does NOT touch the filesystem or the provider
 * directly for context — it consumes the diffs and the context the context
 * agent already retrieved, assembles a single grounded prompt, and streams the
 * model's review out token-by-token.
 *
 * The prompt-construction here is the "iterative prompt design" surface: the
 * system prompt above and the assembly below are what was tuned over many runs.
 */
export class ReviewAgent {
  constructor(private readonly provider: AIProvider) {}

  /** Build the grounded user prompt from diffs + per-file retrieved context. */
  buildPrompt(
    diffs: FileDiff[],
    contextByFile: Map<string, ScoredChunk[]>,
  ): string {
    const parts: string[] = [];
    for (const diff of diffs) {
      parts.push(`### Changed file: ${diff.filePath}\n`);
      parts.push('```diff\n' + diff.patch.trim() + '\n```\n');

      const ctx = contextByFile.get(diff.filePath) ?? [];
      if (ctx.length > 0) {
        parts.push('Relevant context from the codebase:\n');
        for (const { chunk, score } of ctx) {
          parts.push(
            `From \`${chunk.filePath}\` (lines ${chunk.startLine}-${chunk.endLine}, ` +
              `relevance ${score.toFixed(2)}):\n` +
              '```\n' +
              chunk.text.trim() +
              '\n```\n',
          );
        }
      }
      parts.push('\n---\n');
    }
    return parts.join('\n');
  }

  /**
   * Stream the review. Yields the same GenerateChunk stream the provider does,
   * so callers can forward tokens to stdout or an SSE channel unchanged.
   */
  review(
    diffs: FileDiff[],
    contextByFile: Map<string, ScoredChunk[]>,
  ): AsyncIterable<GenerateChunk> {
    const prompt = this.buildPrompt(diffs, contextByFile);
    return this.provider.generate({
      system: SYSTEM_PROMPT,
      prompt,
      temperature: 0.2,
    });
  }
}
