/**
 * TOML 表级的小手术 (E-01 渠道 / E-03 MCP): 只动指定的 [表] 那几行, 别的行一个字节不动。
 *
 *   · 表 = 从 `[name]` 那一行到下一个不属于它的表头之前; 它的子表 `[name.xxx]` 算它的一部分 (删的时候一起删)
 *   · 表名里带点的写法照 Codex 的习惯: mcp_servers.<名> / model_providers.<名>; 名字只认 [\w-]
 *   · 多行字符串 / 多行数组里的 `[` 不当表头
 */

export type TableSpan = { start: number; end: number; bodyEnd: number };

const header = (line: string): string | null => {
  const m = /^\s*\[([^\[\]]+)\]\s*(#.*)?$/.exec(line);
  return m ? m[1].trim().replace(/"/g, '') : null;
};

/** 找表: start = 表头行, bodyEnd = 自己这张表 (不含子表) 结束, end = 连同子表一起结束 */
export function findTable(lines: string[], name: string): TableSpan | null {
  let inStr: string | null = null;
  let start = -1, bodyEnd = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inStr) { if (line.includes(inStr)) inStr = null; continue; }
    const tri = /("""|''')/.exec(line);
    if (tri && (line.split(tri[1]).length - 1) % 2 === 1) { inStr = tri[1]; continue; }
    const h = header(line);
    if (h === null) continue;
    if (start < 0) { if (h === name) start = i; continue; }
    if (bodyEnd < 0) bodyEnd = i;
    if (h !== name && !h.startsWith(`${name}.`)) {
      /* 表尾的空行留给下一张表 */
      let end = i;
      while (end > start + 1 && !lines[end - 1].trim()) end--;
      return { start, end, bodyEnd: Math.min(bodyEnd, end) };
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  while (end > start + 1 && !lines[end - 1].trim()) end--;
  return { start, end, bodyEnd: bodyEnd < 0 ? end : Math.min(bodyEnd, end) };
}

const lit = (v: string, kind?: 'int' | 'bool' | 'raw') => (kind ? v : `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);

/** 读表里的一个键 (只看自己这张表, 不看子表) */
export function readTableKey(text: string, table: string, key: string): string | null {
  const lines = text.split('\n');
  const t = findTable(lines, table);
  if (!t) return null;
  for (let i = t.start + 1; i < t.bodyEnd; i++) {
    const m = /^\s*([\w-]+|"[^"]+")\s*=\s*(.*)$/.exec(lines[i]);
    if (m && m[1].replace(/"/g, '') === key) {
      const q = /^"((?:[^"\\]|\\.)*)"/.exec(m[2]) ?? /^'([^']*)'/.exec(m[2]);
      return q ? q[1] : m[2].replace(/\s+#.*$/, '').trim();
    }
  }
  return null;
}

/** 设 / 删表里的一个键; 表不存在且要设值 = 在文件末尾新建这张表 */
export function setTableKey(text: string, table: string, key: string, value: string | null, kind?: 'int' | 'bool' | 'raw'): string {
  const lines = text.split('\n');
  const t = findTable(lines, table);
  if (!t) {
    if (value === null) return text;
    const trailing = text.endsWith('\n') ? '' : '\n';
    return `${text}${trailing}${text.trim() ? '\n' : ''}[${table}]\n${key} = ${lit(value, kind)}\n`;
  }
  for (let i = t.start + 1; i < t.bodyEnd; i++) {
    const m = /^\s*([\w-]+|"[^"]+")\s*=/.exec(lines[i]);
    if (m && m[1].replace(/"/g, '') === key) {
      if (value === null) lines.splice(i, 1); else lines[i] = `${key} = ${lit(value, kind)}`;
      return lines.join('\n');
    }
  }
  if (value === null) return text;
  /* 插在这张表自己最后一个非空行之后 */
  let at = t.bodyEnd;
  while (at > t.start + 1 && !lines[at - 1].trim()) at--;
  lines.splice(at, 0, `${key} = ${lit(value, kind)}`);
  return lines.join('\n');
}

/** 删整张表 (连子表); 返回新文本和被删的原文 (调用方自己决定要不要留底) */
export function deleteTable(text: string, table: string): { text: string; removed: string | null } {
  const lines = text.split('\n');
  const t = findTable(lines, table);
  if (!t) return { text, removed: null };
  const removed = lines.slice(t.start, t.end).join('\n');
  /* 连表后面的一个空行一起去掉, 不留两个空行 */
  let end = t.end;
  if (end < lines.length && !lines[end].trim()) end++;
  lines.splice(t.start, end - t.start);
  return { text: lines.join('\n'), removed };
}
