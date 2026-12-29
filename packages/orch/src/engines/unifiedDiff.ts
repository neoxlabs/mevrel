/** 统一 diff (unified diff) → 每个 hunk 的 旧文本 / 新文本 / 起始行, 喂给时间线的改动卡 (edit_file_stream) */
export interface DiffHunk { oldString: string; newString: string; startLine: number }

export function parseUnifiedDiff(diff: string): { hunks: DiffHunk[]; additions: number; removals: number } {
  const hunks: DiffHunk[] = [];
  let cur: { old: string[]; neu: string[]; start: number } | null = null;
  let additions = 0;
  let removals = 0;
  const flush = () => {
    if (cur) hunks.push({ oldString: cur.old.join('\n'), newString: cur.neu.join('\n'), startLine: cur.start });
    cur = null;
  };
  for (const line of diff.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) { flush(); cur = { old: [], neu: [], start: Number(h[2]) || 1 }; continue; }
    if (!cur) continue;
    if (line.startsWith('---') || line.startsWith('+++')) continue;
    if (line.startsWith('+')) { cur.neu.push(line.slice(1)); additions++; }
    else if (line.startsWith('-')) { cur.old.push(line.slice(1)); removals++; }
    else if (line.startsWith(' ')) { cur.old.push(line.slice(1)); cur.neu.push(line.slice(1)); }
    else if (line === '\\ No newline at end of file') continue;
    else if (line === '') { cur.old.push(''); cur.neu.push(''); }
  }
  flush();
  /* 末尾空行是 split 带出来的, 去掉 */
  for (const h of hunks) {
    if (h.oldString.endsWith('\n') && h.newString.endsWith('\n')) { h.oldString = h.oldString.slice(0, -1); h.newString = h.newString.slice(0, -1); }
  }
  return { hunks, additions, removals };
}
