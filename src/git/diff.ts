import { simpleGit, SimpleGit } from 'simple-git';

export interface FileDiff {
  filePath: string;
  /** The raw unified diff for this file (hunks + headers). */
  patch: string;
}

export interface DiffResult {
  /** Human-readable description of what was compared, e.g. "main...HEAD". */
  range: string;
  files: FileDiff[];
}

/**
 * Pulls a git diff out of a repository. Supports:
 *   - working tree vs HEAD (default, i.e. uncommitted changes)
 *   - a ref range like "main..HEAD" or "HEAD~1..HEAD"
 *
 * The diff is split per-file so the review agent can retrieve targeted context
 * for each changed file independently.
 */
export async function getDiff(
  repoPath: string,
  range?: string,
): Promise<DiffResult> {
  const git: SimpleGit = simpleGit(repoPath);

  const args = range ? [range] : [];
  const raw = await git.diff(args);
  const effectiveRange = range ?? 'working-tree..HEAD';

  return { range: effectiveRange, files: splitByFile(raw) };
}

/**
 * Split a unified diff into per-file patches. Each file section in a git diff
 * begins with a "diff --git a/<path> b/<path>" line.
 */
export function splitByFile(raw: string): FileDiff[] {
  if (!raw.trim()) return [];
  const lines = raw.split('\n');
  const files: FileDiff[] = [];
  let current: { path: string; buf: string[] } | null = null;

  const push = () => {
    if (current) files.push({ filePath: current.path, patch: current.buf.join('\n') });
  };

  for (const line of lines) {
    const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (m) {
      push();
      current = { path: m[2], buf: [line] };
    } else if (current) {
      current.buf.push(line);
    }
  }
  push();
  return files;
}
