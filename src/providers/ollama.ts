import {
  AIProvider,
  EmbedRequest,
  EmbedResult,
  GenerateChunk,
  GenerateRequest,
  ProviderError,
} from './provider.js';

export interface OllamaOptions {
  baseUrl: string; // e.g. http://localhost:11434
  model: string; // e.g. llama3.1
  embedModel: string; // e.g. nomic-embed-text
}

/**
 * Talks to a locally running Ollama daemon. Ollama exposes a line-delimited
 * JSON stream from /api/generate, which maps cleanly onto our AsyncIterable
 * contract — we parse one JSON object per newline and yield its token.
 */
export class OllamaProvider implements AIProvider {
  readonly name = 'ollama';

  constructor(private readonly opts: OllamaOptions) {}

  async embed(req: EmbedRequest): Promise<EmbedResult> {
    const vectors: number[][] = [];
    // Ollama embeds one prompt per call; batch them sequentially.
    for (const input of req.input) {
      const res = await fetch(`${this.opts.baseUrl}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: this.opts.embedModel, prompt: input }),
      });
      if (!res.ok) {
        throw new ProviderError(
          this.name,
          `embeddings failed: ${res.status} ${res.statusText}`,
          res.status >= 500,
        );
      }
      const json = (await res.json()) as { embedding: number[] };
      vectors.push(json.embedding);
    }
    return { vectors, model: this.opts.embedModel };
  }

  async *generate(req: GenerateRequest): AsyncIterable<GenerateChunk> {
    const res = await fetch(`${this.opts.baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.opts.model,
        system: req.system,
        prompt: req.prompt,
        stream: true,
        options: {
          temperature: req.temperature ?? 0.2,
          num_predict: req.maxTokens ?? 2048,
        },
      }),
    });

    if (!res.ok || !res.body) {
      throw new ProviderError(
        this.name,
        `generate failed: ${res.status} ${res.statusText}`,
        res.status >= 500,
      );
    }

    // Ollama streams newline-delimited JSON. Decode the byte stream, split on
    // newlines, and yield each token as it arrives.
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let nl: number;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const obj = JSON.parse(line) as { response?: string; done?: boolean };
        if (obj.response) yield { token: obj.response, done: false };
        if (obj.done) {
          yield { token: '', done: true };
          return;
        }
      }
    }
    yield { token: '', done: true };
  }
}
