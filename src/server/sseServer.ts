import express, { Request, Response } from 'express';

import { Config } from '../config/config.js';
import { Orchestrator } from '../pipeline/orchestrator.js';
import { log } from '../utils/logger.js';

/**
 * Exposes the review pipeline over Server-Sent Events.
 *
 * GET /review?repo=<path>&range=<gitRange>
 *
 * The handler opens an SSE stream and forwards every PipelineEvent as a named
 * event. Because the orchestrator is an async generator of events, the server
 * is a thin adapter: each event becomes one `event:`/`data:` SSE frame, and the
 * review streams to the client token-by-token exactly as it is produced.
 */
export function createServer(cfg: Config) {
  const app = express();

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true, provider: cfg.provider });
  });

  app.get('/review', async (req: Request, res: Response) => {
    const repo = (req.query.repo as string) ?? process.cwd();
    const range = req.query.range as string | undefined;

    // Standard SSE headers.
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const orchestrator = new Orchestrator(cfg, { repoPath: repo, range });
    try {
      for await (const ev of orchestrator.run()) {
        switch (ev.type) {
          case 'stage':
            send('stage', { stage: ev.stage, detail: ev.detail });
            break;
          case 'token':
            send('token', { token: ev.token });
            break;
          case 'done':
            send('done', { review: ev.review });
            break;
          case 'error':
            send('error', { message: ev.message });
            break;
        }
      }
    } catch (err) {
      send('error', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      res.end();
    }
  });

  return app;
}

export function startServer(cfg: Config): void {
  const app = createServer(cfg);
  app.listen(cfg.server.port, () => {
    log.info(`SSE server listening on http://localhost:${cfg.server.port}`);
    log.info(`try: curl -N "http://localhost:${cfg.server.port}/review?repo=$(pwd)"`);
  });
}
