import {
  AIProvider,
  EmbedRequest,
  EmbedResult,
  GenerateChunk,
  GenerateRequest,
  ProviderError,
} from './provider.js';

export interface MistralOptions {
  apiKey: string;
  model: string; // e.g. mistral-small-latest
  embedModel: string; // e.g. mistral-embed
  baseUrl?: string;
}

const DEFAULT_BASE = 'https://api.mistral.ai/v1';

/**
 * Talks to Mistral's API, which is OpenAI-compatible. Chat completions stream
 * as SSE with delta tokens, and embeddings return one vector per input.
 */
export class MistralProvider implements AIProvider {
  readonly name = 'mistral';
  private readonly base: string;

  constructor(private readonly opts: MistralOptions) {
    this.base = opts.baseUrl ?? DEFAULT_BASE;
  }

  async embed(req: EmbedRequest): Promise<EmbedResult> {
    const res = await fetch(`${this.base}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.opts.apiKey}`,
      },
      body: JSON.stringify({ model: this.opts.embedModel, input: req.input }),
    });
    if (!res.ok) {
      throw new ProviderError(
        this.name,
        `embeddings failed: ${res.status} ${res.statusText}`,
        res.status >= 500 || res.status === 429,
      );
    }
    const json = (await res.json()) as { data: { embedding: number[] }[] };
    return {
      vectors: json.data.map((d) => d.embedding),
      model: this.opts.embedModel,
    };
  }

  async *generate(req: GenerateRequest): AsyncIterable<GenerateChunk> {
    const messages = [
      ...(req.system ? [{ role: 'system', content: req.system }] : []),
      { role: 'user', content: req.prompt },
    ];

    const res = await fetch(`${this.base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.opts.apiKey}`,
      },
      body: JSON.stringify({
        model: this.opts.model,
        messages,
        stream: true,
        temperature: req.temperature ?? 0.2,
        max_tokens: req.maxTokens ?? 2048,
      }),
    });

    if (!res.ok || !res.body) {
      throw new ProviderError(
        this.name,
        `generate failed: ${res.status} ${res.statusText}`,
        res.status >= 500 || res.status === 429,
      );
    }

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
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          yield { token: '', done: true };
          return;
        }
        if (!payload) continue;
        const obj = JSON.parse(payload) as {
          choices?: { delta?: { content?: string } }[];
        };
        const text = obj.choices?.[0]?.delta?.content;
        if (text) yield { token: text, done: false };
      }
    }
    yield { token: '', done: true };
  }
}
