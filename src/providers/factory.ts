import { Config, ProviderName, resolveApiKey } from '../config/config.js';
import { GeminiProvider } from './gemini.js';
import { MistralProvider } from './mistral.js';
import { OllamaProvider } from './ollama.js';
import { AIProvider } from './provider.js';

/**
 * Build a concrete provider from config. This is the ONLY place in the codebase
 * that knows about concrete provider classes; everything else depends on the
 * AIProvider interface. Changing `config.provider` re-routes the whole pipeline
 * here without touching any agent code.
 */
export function createProvider(
  cfg: Config,
  which: ProviderName = cfg.provider,
): AIProvider {
  const pc = cfg.providers[which];
  switch (which) {
    case 'ollama':
      return new OllamaProvider({
        baseUrl: pc.baseUrl ?? 'http://localhost:11434',
        model: pc.model,
        embedModel: pc.embedModel,
      });
    case 'gemini':
      return new GeminiProvider({
        apiKey: resolveApiKey(pc),
        model: pc.model,
        embedModel: pc.embedModel,
        baseUrl: pc.baseUrl,
      });
    case 'mistral':
      return new MistralProvider({
        apiKey: resolveApiKey(pc),
        model: pc.model,
        embedModel: pc.embedModel,
        baseUrl: pc.baseUrl,
      });
    default: {
      // Exhaustiveness check: if a ProviderName is added without a case here,
      // this line fails to compile.
      const _exhaustive: never = which;
      throw new Error(`Unknown provider: ${String(_exhaustive)}`);
    }
  }
}
