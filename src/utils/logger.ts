import pc from 'picocolors';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const order: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

let threshold: LogLevel = 'info';

export function setLogLevel(level: LogLevel): void {
  threshold = level;
}

function emit(level: LogLevel, label: string, msg: string): void {
  if (order[level] < order[threshold]) return;
  // Logs go to stderr so they never pollute streamed review output on stdout.
  process.stderr.write(`${label} ${msg}\n`);
}

export const log = {
  debug: (m: string) => emit('debug', pc.gray('debug'), m),
  info: (m: string) => emit('info', pc.cyan('info '), m),
  warn: (m: string) => emit('warn', pc.yellow('warn '), m),
  error: (m: string) => emit('error', pc.red('error'), m),
  step: (m: string) => emit('info', pc.magenta('step '), pc.bold(m)),
};
