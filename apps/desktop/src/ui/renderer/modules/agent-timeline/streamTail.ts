
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
/** 只有块标记、还没有正文: 「3」「3.」「-」「#」「>」「---」;
 *  11-28 晚: 也包括列表号后面只来了加粗 / 斜体的开头「2. *」「2. **」「- _」—— 「2. *」会被当成项里套一个空的无序列表, 多出 6px, 下一个 * 到了又塌回去 */
const BARE_MARKER_RE = /^\s{0,3}(?:(?:\d{1,9}[.)]?|[-*+])(?:\s+[*_]{1,3})?|#{1,6}|>|[-=_*]{2,}|`{1,2}|~{1,2})\s*$/;
const TABLE_DELIM_RE = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function insideOpenFence(lines: string[]): boolean {
  let open: string | null = null;
  for (const line of lines) {
    const m = FENCE_RE.exec(line);
    if (!m) continue;
    const tick = m[1][0];
    if (open === null) open = tick;
    else if (open === tick) open = null;
  }
  return open !== null;
}

export function stabilizeStreamingTail(text: string): string {
  if (!text) return text;
  const lines = text.split('\n');
  const last = lines[lines.length - 1];
  const head = lines.slice(0, -1);

  /* 代码块里面: 每一行照常出 (围栏没闭合时 markdown 自己会补);
   * 只有正在写的收尾围栏「`」「``」不显示 —— 否则它先当一行代码多出 22px, 写满三个反引号那一帧整行消失 */
  if (insideOpenFence(head)) return /^\s{0,3}(`{1,3}|~{1,3})$/.test(last) ? head.join('\n') : text;

  if (/\n[ \t]*\n[ \t]*$/.test(text)) return stabilizeStreamingTail(text.replace(/(\n[ \t]*)+$/, ''));

  /* 正在写围栏开头那一行 (「```pyt」): 整行等写完 */
  if (FENCE_RE.test(last) || /^\s{0,3}`{1,2}$/.test(last)) return head.join('\n');

  /* 只有块标记、还没正文 */
  if (BARE_MARKER_RE.test(last)) return head.join('\n');

  /* 表格: 末尾连续的「|」行里还没有写完的分隔行 → 整块先不显示 */
  {
    let end = lines.length - 1;
    while (end >= 0 && lines[end].trim() === '') end--;
    let start = end;
    while (start >= 0 && lines[start].trimStart().startsWith('|')) start--;
    start++;
    if (start <= end && end >= 0 && lines[end].trimStart().startsWith('|')) {
      const delimDone = end - start >= 2
        || (end - start === 1 && TABLE_DELIM_RE.test(lines[start + 1]) && end < lines.length - 1);
      if (!delimDone) return lines.slice(0, start).join('\n');
      if (end === lines.length - 1) return head.join('\n') + '\n';
    }
  }

  /* 最后一段里没闭合的 ** 和 `: 补上闭合符; 闭合符后面还没有字就先把开符号拿掉 */
  let paraStart = text.lastIndexOf('\n\n');
  paraStart = paraStart < 0 ? 0 : paraStart + 2;
  const para = text.slice(paraStart);
  if (para.split('\n').some((l) => FENCE_RE.test(l))) return text;
  let out = text;
  /* 闭合符要贴着最后一个字, 不能落到换行后面 */
  const close = (s: string, mark: string) => {
    const body = s.replace(/\s+$/, '');
    return body + mark + s.slice(body.length);
  };
  const ticks = (para.match(/`/g) || []).length;
  if (ticks % 2 === 1) {
    const at = out.lastIndexOf('`');
    out = out.slice(at + 1).trim() ? close(out, '`') : out.slice(0, at);
  }
  const p2 = out.slice(paraStart);
  /* 行内代码里的 ** 不算 */
  const bold = (p2.replace(/`[^`]*`/g, '').match(/\*\*/g) || []).length;
  if (bold % 2 === 1) {
    const at = out.lastIndexOf('**');
    out = out.slice(at + 2).trim() ? close(out, '**') : out.slice(0, at);
  }
  return out;
}
