import {
  AIProvider,
  EmbedRequest,
  EmbedResult,
  GenerateChunk,
  GenerateRequest,
  ProviderError,
} from './provider.js';

export interface GeminiOptions {
  apiKey: string;
  model: string; // e.g. gemini-1.5-flash
  embedModel: string; // e.g. text-embedding-004
  baseUrl?: string;
}

const DEFAULT_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Talks to Google's Generative Language API. Generation uses the
 * streamGenerateContent endpoint with alt=sse, so the response is a real
 * Server-Sent Events stream of partial candidates.
 */
export class GeminiProvider implements AIProvider {
  readonly name = 'gemini';
  private readonly base: string;

  constructor(private readonly opts: GeminiOptions) {
    this.base = opts.baseUrl ?? DEFAULT_BASE;
  }

  async embed(req: EmbedRequest): Promise<EmbedResult> {
    // batchEmbedContents embeds many inputs in one round trip.
    const url = `${this.base}/models/${this.opts.embedModel}:batchEmbedContents?key=${this.opts.apiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: req.input.map((text) => ({
          model: `models/${this.opts.embedModel}`,
          content: { parts: [{ text }] },
        })),
      }),
    });
    if (!res.ok) {
      throw new ProviderError(
        this.name,
        `embeddings failed: ${res.status} ${res.statusText}`,
        res.status >= 500 || res.status === 429,
      );
    }
    const json = (await res.json()) as { embeddings: { values: number[] }[] };
    return {
      vectors: json.embeddings.map((e) => e.values),
      model: this.opts.embedModel,
    };
  }

  async *generate(req: GenerateRequest): AsyncIterable<GenerateChunk> {
    const url =
      `${this.base}/models/${this.opts.model}:streamGenerateContent` +
      `?alt=sse&key=${this.opts.apiKey}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: req.system
          ? { parts: [{ text: req.system }] }
          : undefined,
        contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
        generationConfig: {
          temperature: req.temperature ?? 0.2,
          maxOutputTokens: req.maxTokens ?? 2048,
        },
      }),
    });

    if (!res.ok || !res.body) {
      throw new ProviderError(
        this.name,
        `generate failed: ${res.status} ${res.statusText}`,
        res.status >= 500 || res.status === 429,
      );
    }

    // Parse the SSE stream: events are separated by blank lines, payload lines
    // start with "data: ".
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
        if (!payload || payload === '[DONE]') continue;
        const obj = JSON.parse(payload) as {
          candidates?: { content?: { parts?: { text?: string }[] } }[];
        };
        const text = obj.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) yield { token: text, done: false };
      }
    }
    yield { token: '', done: true };
  }
}
