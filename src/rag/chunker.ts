export interface Chunk {
  id: string;
  filePath: string;
  startLine: number;
  endLine: number;
  text: string;
}

/**
 * Split a file's contents into overlapping, line-aligned chunks.
 *
 * We chunk on line boundaries (not raw character offsets) so retrieved context
 * is always whole lines — much easier for the review agent to reason about and
 * to cite back to the user. Overlap preserves context that straddles a
 * boundary (e.g. a function signature in one chunk, its body in the next).
 */
export function chunkFile(
  filePath: string,
  contents: string,
  chunkSize: number,
  overlap: number,
): Chunk[] {
  const lines = contents.split('\n');
  const chunks: Chunk[] = [];

  let startLine = 0;
  let buf: string[] = [];
  let bufChars = 0;
  let index = 0;

  const flush = (endLine: number) => {
    if (buf.length === 0) return;
    chunks.push({
      id: `${filePath}#${index++}`,
      filePath,
      startLine: startLine + 1, // 1-based for human-readable output
      endLine: endLine + 1,
      text: buf.join('\n'),
    });
  };

  for (let i = 0; i < lines.length; i++) {
    buf.push(lines[i]);
    bufChars += lines[i].length + 1;

    if (bufChars >= chunkSize) {
      flush(i);
      // Re-seed the next buffer with the tail of this one for overlap.
      const tail: string[] = [];
      let tailChars = 0;
      for (let j = buf.length - 1; j >= 0 && tailChars < overlap; j--) {
        tail.unshift(buf[j]);
        tailChars += buf[j].length + 1;
      }
      buf = tail;
      bufChars = tailChars;
      startLine = i - tail.length + 1;
    }
  }
  flush(lines.length - 1);
  return chunks;
}
