import { ScoredChunk } from '../rag/vectorStore.js';
import { FileDiff } from '../git/diff.js';

export type Stage =
  | 'idle'
  | 'indexing'
  | 'diffing'
  | 'retrieving'
  | 'reviewing'
  | 'done'
  | 'error';

/**
 * The state object threaded through every stage of the pipeline. Each stage
 * reads what it needs and writes its output here, so the orchestrator can be a
 * simple linear driver and any stage's output is inspectable for debugging.
 */
export interface PipelineState {
  stage: Stage;
  repoPath: string;
  range?: string;

  // populated by the context agent
  indexedChunks: number;

  // populated by the diff stage
  diffs: FileDiff[];

  // populated by the retrieval stage: changed-file path -> supporting context
  contextByFile: Map<string, ScoredChunk[]>;

  // populated by the review agent (accumulated streamed output)
  review: string;

  error?: string;
}

export function initialState(repoPath: string, range?: string): PipelineState {
  return {
    stage: 'idle',
    repoPath,
    range,
    indexedChunks: 0,
    diffs: [],
    contextByFile: new Map(),
    review: '',
  };
}

/** Events emitted by the orchestrator so callers (CLI, SSE) can react live. */
export type PipelineEvent =
  | { type: 'stage'; stage: Stage; detail?: string }
  | { type: 'token'; token: string }
  | { type: 'done'; review: string }
  | { type: 'error'; message: string };
