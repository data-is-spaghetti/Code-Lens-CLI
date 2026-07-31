#!/usr/bin/env node
import { Command } from 'commander';
import pc from 'picocolors';

import { loadConfig } from './config/config.js';
import { Orchestrator } from './pipeline/orchestrator.js';
import { startServer } from './server/sseServer.js';
import { log, setLogLevel, LogLevel } from './utils/logger.js';

const program = new Command();

program
  .name('codelens')
  .description(
    'Multi-agent LLM code review. A context agent builds RAG over your repo ' +
      'and feeds a review agent that reasons over git diffs.',
  )
  .version('0.1.0')
  .option('--log-level <level>', 'debug | info | warn | error', 'info');

program
  .command('review', { isDefault: true })
  .description('Review changes in a git repository and stream the result')
  .option('-r, --repo <path>', 'path to the git repository', process.cwd())
  .option(
    '-c, --range <range>',
    'git range to review (e.g. "main..HEAD"). Default: uncommitted changes',
  )
  .action(async (opts) => {
    applyLogLevel();
    const cfg = await loadConfig(opts.repo);
    const orchestrator = new Orchestrator(cfg, {
      repoPath: opts.repo,
      range: opts.range,
    });

    // Drive the pipeline and render events. Tokens stream to stdout; stage
    // markers and the final verdict are decoration around them.
    process.stdout.write(pc.bold('\nCodeLens review\n\n'));
    for await (const ev of orchestrator.run()) {
      switch (ev.type) {
        case 'stage':
          log.step(`${ev.stage}${ev.detail ? ` — ${ev.detail}` : ''}`);
          break;
        case 'token':
          process.stdout.write(ev.token);
          break;
        case 'done':
          process.stdout.write('\n\n');
          log.info('review complete');
          break;
        case 'error':
          log.error(ev.message);
          process.exitCode = 1;
          break;
      }
    }
  });

program
  .command('serve')
  .description('Run the SSE server that streams reviews over HTTP')
  .action(async () => {
    applyLogLevel();
    const cfg = await loadConfig();
    startServer(cfg);
  });

function applyLogLevel(): void {
  const lvl = program.opts().logLevel as LogLevel;
  setLogLevel(lvl);
}

program.parseAsync().catch((err) => {
  log.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
