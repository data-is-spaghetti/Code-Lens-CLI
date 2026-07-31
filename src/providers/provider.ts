/**
 * The provider abstraction.
 *
 * Every supported backend (Ollama, Gemini, Mistral) implements this single
 * interface. The rest of the system depends ONLY on this interface, never on a
 * concrete provider. Swapping providers is therefore a config change, not a
 * code change — see `factory.ts` and `config/config.ts`.
 */

export interface EmbedRequest {
  /** One or more pieces of text to turn into vectors. */
  input: string[];
}

export interface EmbedResult {
  /** One vector per input, in the same order. */
  vectors: number[][];
  /** Embedding model that produced the vectors (for logging / cache keys). */
  model: string;
}

export interface GenerateRequest {
  system?: string;
  prompt: string;
  /** 0 = deterministic, higher = more creative. */
  temperature?: number;
  maxTokens?: number;
}

/**
 * A streaming chunk of generated text. `done` is true on the final chunk and
 * the `token` is the empty string at that point.
 */
export interface GenerateChunk {
  token: string;
  done: boolean;
}

export interface AIProvider {
  /** Stable identifier, e.g. "ollama", "gemini", "mistral". */
  readonly name: string;

  /** Turn text into embedding vectors (used by the context agent's RAG step). */
  embed(req: EmbedRequest): Promise<EmbedResult>;

  /**
   * Generate a completion, yielding tokens as they arrive. Consumers can either
   * stream tokens to stdout / an SSE channel or accumulate them into a string.
   */
  generate(req: GenerateRequest): AsyncIterable<GenerateChunk>;
}

/** Thrown when a provider call fails in a way the retry layer can inspect. */
export class ProviderError extends Error {
  constructor(
    public readonly provider: string,
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}
