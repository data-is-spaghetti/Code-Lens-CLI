# Architecture & Defense Notes

This document explains how CodeLens is built and, importantly, maps each claim on the résumé bullet to the exact code that backs it. Read this before an interview so you can answer "show me where" for any line.

---

## 1. End-to-end data flow

```
codelens review --range main..HEAD
        │
        ▼
  Orchestrator.run()  ── async generator of PipelineEvent ──┐
        │                                                    │
   ┌────┴─────┐   ┌──────────┐   ┌────────────┐   ┌──────────▼──────┐
   │ indexing │──►│ diffing  │──►│ retrieving │──►│   reviewing     │
   └────┬─────┘   └────┬─────┘   └─────┬──────┘   └────────┬────────┘
   ContextAgent     git/diff.ts   ContextAgent        ReviewAgent
   .index()         getDiff()     .retrieveFor()      .review()  ──► tokens
   embeds repo      splits diff   cosine top-k        grounded prompt
        │            per file         │              + provider.generate()
        ▼                             ▼                       │
   VectorStore  ◄────── query embedding ──────────────────────┘
   (cosine sim)
```

State (`PipelineState`) is created once and threaded through all four stages. Each stage writes its output into it (`indexedChunks`, `diffs`, `contextByFile`, `review`), so the entire run is inspectable at any point — useful for debugging and the reason the orchestrator can stay a simple linear driver.

The orchestrator is an **async generator** (`async *run()`). It `yield`s events: `stage`, `token`, `done`, `error`. The CLI consumes them and writes tokens to stdout; the SSE server consumes the *same* generator and forwards each event as an SSE frame. Neither owns the pipeline — that is the key decoupling.

---

## 2. Résumé bullet → code map

### "Architected a multi-stage, multi-agent LLM pipeline: a context agent building RAG embeddings over the codebase feeding a review agent that reasons over git diffs, coordinating multi-step task execution and state across stages."

- **Multi-stage pipeline + state coordination** → `src/pipeline/orchestrator.ts` (the four-stage `run()` generator) and `src/pipeline/state.ts` (`PipelineState` threaded through stages).
- **Context agent building RAG embeddings** → `src/agents/contextAgent.ts` `index()`: walks the repo, chunks (`src/rag/chunker.ts`), embeds via the provider, stores in `src/rag/vectorStore.ts`.
- **Review agent reasoning over git diffs** → `src/agents/reviewAgent.ts` consumes diffs (`src/git/diff.ts`) + retrieved context and generates the review.
- **"feeding"** → the context agent's `retrieveFor(diff)` output is what the review agent receives as grounding; the orchestrator is the wire between them.

### "Built a pluggable AI-provider abstraction (Ollama, Gemini, Mistral) swappable via one config key, with iterative prompt design and retry-based fallback handling on remote LLM calls for production-grade reliability."

- **Pluggable abstraction** → `src/providers/provider.ts` defines `AIProvider`. Three implementations: `ollama.ts`, `gemini.ts`, `mistral.ts`. Everything else depends only on the interface.
- **Swappable via one config key** → `config.provider` in `codelens.config.json`. `src/providers/factory.ts` is the *only* module that imports concrete classes; changing the key re-routes the whole pipeline.
- **Iterative prompt design** → `src/agents/reviewAgent.ts`: the `SYSTEM_PROMPT` and `buildPrompt()` assembly (diff first, then labelled context with relevance scores and line ranges).
- **Retry-based fallback handling** → `src/utils/retry.ts`: `withRetry` (exponential backoff + jitter, retryable-error classification) and `withFallback` (escalate to the secondary provider on hard failure). Wrapped around every remote embed call in the context agent.

### "Streamed token-by-token output via Server-Sent Events."

- **Token streaming** → every provider's `generate()` returns `AsyncIterable<GenerateChunk>`; tokens are yielded as they arrive.
- **Over SSE** → `src/server/sseServer.ts` `GET /review` opens an event stream and forwards each pipeline event as a `token` SSE frame.
- **Wire-format normalization** → Ollama streams newline-delimited JSON; Gemini and Mistral stream SSE deltas. Each provider parses its own format into the one common chunk type.

---

## 3. Key design decisions (and the trade-offs)

**Why two agents instead of one prompt?**
Separation of concerns and grounding quality. The context agent owns retrieval (filesystem + embeddings); the review agent owns reasoning (prompt + generation). This means you can change retrieval (e.g. swap the vector store) without touching review logic, and the reviewer always sees related code — not just the diff — which is what catches cross-file bugs. Trade-off: two embedding round-trips (index once, query per file) cost latency; mitigated by batching a file's chunks into one embed call.

**Why an in-memory vector store?**
A single repo's chunks fit in memory, and cosine over a few thousand vectors is sub-millisecond, so a database would be premature. The store exposes only `add`/`search`, so moving to pgvector/Chroma/Pinecone for cross-repo or persistent indexes is a drop-in. Trade-off: the index is rebuilt each run (no persistence) — fine for a CLI, and the honest next step if asked "how would you scale this?"

**Why chunk on line boundaries with overlap?**
Whole-line chunks are easy for the model to cite back ("lines 12–18") and overlap preserves context that straddles a boundary (a function signature in one chunk, its body in the next). Trade-off: line-based chunking is language-agnostic but not syntax-aware; a tree-sitter/AST chunker would respect function boundaries better — a clean improvement to name.

**Why async generators everywhere?**
Streaming is the core UX. Modeling provider output, agent output, and the orchestrator all as async iterables means tokens flow from the HTTP socket straight to stdout/SSE with no buffering and one consistent contract. Back-pressure is handled naturally by `for await`.

**Why retry + fallback rather than just retry?**
Retry with backoff absorbs transient faults (429s, 5xx, dropped sockets). But if a provider has a real outage, retrying forever still fails — so `withFallback` escalates to a configured secondary provider once the primary's attempts are exhausted. Errors carry a `retryable` flag derived from HTTP status so non-retryable errors (e.g. a 400 bad request) fail fast instead of wasting attempts.

**Why does the factory have an exhaustiveness check?**
The `default` branch assigns `which` to `never`. If someone adds a provider to the `ProviderName` union without adding a `case`, the build fails — the type system enforces that every provider is handled.

**Why logs to stderr?**
The streamed review owns stdout, so `codelens review > review.md` produces a clean file while progress still shows in the terminal.

---

## 4. Questions you should expect — and the honest answers

**"What happens if two changed files retrieve the same chunk?"**
They both get it; retrieval is per-file and independent. No dedup across files today — a reasonable optimization is to dedup context at prompt-assembly time to save tokens.

**"How do you keep the prompt under the model's context window?"**
Currently bounded indirectly by `topK` and `chunkSize`. The honest gap: there's no hard token budget or truncation yet. The fix is a token counter at `buildPrompt()` that trims lowest-relevance chunks until it fits.

**"Embeddings cost money / time on every run — how would you cache?"**
Key each chunk by a hash of its text + the embed model name; persist vectors keyed by that hash so unchanged files are never re-embedded. The `VectorStore` interface already isolates where that cache would live.

**"Is the review deterministic?"**
Generation temperature is 0.2 for stability, not 0 — so largely consistent but not byte-identical. Embeddings are deterministic for a fixed model.

**"How is this different from just pasting a diff into a chat model?"**
RAG grounding. The reviewer sees the *related* code the diff interacts with, retrieved by similarity, so it can flag issues that aren't visible in the diff alone (a caller that breaks, a contract the change violates).

**"What's the weakest part?"**
Be upfront: no persisted index (re-embeds each run), no hard context-window budgeting, and line-based (not AST-based) chunking. Each has a clear, stated next step above — naming them is stronger than pretending they're solved.

---

## 5. Local end-to-end check

The pipeline was verified end-to-end against a real git repo with a real diff, using a deterministic stub provider (no network): the context agent indexed the repo, the diff was extracted and split per file, retrieval returned the relevant chunk by cosine similarity, and the review agent streamed a grounded review token-by-token. To run a real review, point it at a repo with Ollama running locally or a Gemini/Mistral key set, then `codelens review`.
