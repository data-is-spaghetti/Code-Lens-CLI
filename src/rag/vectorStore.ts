import { Chunk } from './chunker.js';

interface StoredVector {
  chunk: Chunk;
  vector: number[];
  norm: number; // pre-computed L2 norm for fast cosine
}

export interface ScoredChunk {
  chunk: Chunk;
  score: number;
}

/**
 * A minimal in-memory vector store. It pre-computes each vector's norm so a
 * query is a dot product plus a divide — O(n·d) per search, which is plenty for
 * a single repository. The interface is deliberately small so it can be swapped
 * for pgvector / Chroma / Pinecone behind the same two methods.
 */
export class VectorStore {
  private items: StoredVector[] = [];

  get size(): number {
    return this.items.length;
  }

  add(chunk: Chunk, vector: number[]): void {
    this.items.push({ chunk, vector, norm: l2norm(vector) });
  }

  /** Return the top-k chunks most similar to `query` by cosine similarity. */
  search(query: number[], k: number): ScoredChunk[] {
    const qNorm = l2norm(query) || 1e-8;
    const scored = this.items.map((item) => ({
      chunk: item.chunk,
      score: dot(item.vector, query) / (item.norm * qNorm || 1e-8),
    }));
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, k);
  }
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

function l2norm(v: number[]): number {
  let s = 0;
  for (const x of v) s += x * x;
  return Math.sqrt(s);
}
