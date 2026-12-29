import React, { useEffect, useMemo, useState } from 'react';
import type { DiffLine } from '../types';
import { useI18n } from '../../../hooks/useI18n';
import { langFromPath, type ShikiToken } from '../../../components/shikiHighlighter';
import { highlightInWorker } from '../../../components/shikiWorkerClient';
import { inlineChangeRanges, type InlineRange } from './diffInline';


const PREVIEW_LINES = 12;
const EXPAND_STEP = 200;
/* 片段超过这么多字就不分词 —— 时间线里不值得为一张卡跑大块 Shiki */
const HIGHLIGHT_MAX_CHARS = 40_000;

const isDarkNow = (): boolean => {
  const t = typeof document !== 'undefined' ? document.documentElement.getAttribute('data-theme') : null;
  if (t === 'light') return false;
  if (t === 'dark') return true;
  return typeof matchMedia !== 'undefined' ? matchMedia('(prefers-color-scheme: dark)').matches : true;
};

/** 删除侧 (del + ctx) / 新增侧 (add + ctx) 各拼一段分词, 再按下标映射回每一行 */
function useLineTokens(lines: readonly DiffLine[], file: string | undefined, streaming: boolean | undefined): Map<number, ShikiToken[]> | null {
  const [map, setMap] = useState<Map<number, ShikiToken[]> | null>(null);
  const lang = useMemo(() => (file ? langFromPath(file) : undefined), [file]);
  const doneKey = React.useRef('');
  useEffect(() => {
    if (!lang || streaming || lines.length === 0) return;
    const oldIdx: number[] = [];
    const newIdx: number[] = [];
    lines.forEach((l, i) => {
      if (l.kind === 'del' || l.kind === 'ctx') oldIdx.push(i);
      if (l.kind === 'add' || l.kind === 'ctx') newIdx.push(i);
    });
    const oldText = oldIdx.map((i) => lines[i]!.text).join('\n');
    const newText = newIdx.map((i) => lines[i]!.text).join('\n');
    if (oldText.length + newText.length > HIGHLIGHT_MAX_CHARS) return;
    const theme = isDarkNow() ? 'github-dark' : 'github-light';
    const key = `${lang}\u0000${theme}\u0000${lines.map((l) => l.kind[0]).join('')}\u0000${oldText}\u0000${newText}`;
    if (key === doneKey.current) return;
    let cancelled = false;
    const run = (s: string) => (s ? highlightInWorker(s, lang, theme) : Promise.resolve(null));
    void Promise.all([run(oldText), run(newText)]).then(([o, n]) => {
      if (cancelled || (!o && !n)) return;
      const m = new Map<number, ShikiToken[]>();
      oldIdx.forEach((li, k) => { if (lines[li]!.kind === 'del' && o?.[k]) m.set(li, o[k]!); });
      newIdx.forEach((li, k) => { if (n?.[k]) m.set(li, n[k]!); });
      doneKey.current = key;
      setMap(m);
    });
    return () => { cancelled = true; };
  }, [lines, lang, streaming]);
  return map;
}

/** 一行正文: 有 token 就上色; 有行内改动区间就把那截包一层 <mark> (跨 token 时切开) */
function renderCode(text: string, tokens: ShikiToken[] | undefined, range: InlineRange | undefined): React.ReactNode {
  /* 留着的旧颜色可能属于上一版的这一行: 拼回来对不上就按纯文字画 */
  if (tokens && tokens.map((t) => t.content).join('') !== text) tokens = undefined;
  const segs: Array<{ s: string; color?: string }> = tokens && tokens.length
    ? tokens.map((t) => ({ s: t.content, color: t.color }))
    : [{ s: text }];
  if (!range) {
    if (!tokens) return text || ' ';
    return segs.map((g, i) => <span key={i} style={g.color ? { color: g.color } : undefined}>{g.s}</span>);
  }
  const out: React.ReactNode[] = [];
  let pos = 0;
  segs.forEach((g, i) => {
    const a = pos;
    const b = pos + g.s.length;
    pos = b;
    const style = g.color ? { color: g.color } : undefined;
    const cuts = [a, Math.min(Math.max(range[0], a), b), Math.min(Math.max(range[1], a), b), b];
    for (let c = 0; c < 3; c++) {
      const from = cuts[c]!;
      const to = cuts[c + 1]!;
      if (to <= from) continue;
      const piece = g.s.slice(from - a, to - a);
      out.push(c === 1
        ? <mark key={`${i}-${c}`} className="nx-diff__hl" style={style}>{piece}</mark>
        : <span key={`${i}-${c}`} style={style}>{piece}</span>);
    }
  });
  return out.length ? out : ' ';
}

export const SimpleDiff: React.FC<{
  lines: DiffLine[];
  streaming?: boolean;
  /** 文件路径 —— 只用来认语言做语法着色 */
  file?: string;
  /** 卡头 (文件名 / +N −M / 动作) —— 由调用方给 */
  header?: React.ReactNode;
  /** 旧接口: 卡内右上角浮动的动作。有 header 时不用 */
  actions?: React.ReactNode;
}> = ({ lines, streaming, file, header, actions }) => {
  const { isZh } = useI18n();
  const [shown, setShown] = useState(PREVIEW_LINES);

  const visible = useMemo(() => {
    if (lines.length <= shown) return lines;
    return lines.slice(0, shown);
  }, [lines, shown]);
  const inline = useMemo(() => inlineChangeRanges(lines), [lines]);
  const tokens = useLineTokens(lines, file, streaming);

  const rest = lines.length - visible.length;
  /* 一行行号都没有 (编辑没回起始行): 行号那一列整列不留, 代码贴左 */
  const numbered = useMemo(() => lines.some((l) => (l.kind === 'add' || l.kind === 'del' || l.kind === 'ctx') && (l.newNo != null || l.oldNo != null)), [lines]);

  return (
    <div className={`nx-diff${streaming ? ' is-streaming' : ''}${numbered ? '' : ' is-nonum'}${header ? ' has-head' : ''}`}>
      {header ?? actions}
      {visible.map((l, i) => {
        const prev = i > 0 ? visible[i - 1] : undefined;
        /* 行号按显示的那个号 (newNo ?? oldNo) 算: 删除行跟上一条「非新增」行比, 其余跟上一条「非删除」行比;
         * 紧跟在删除行后面的新增行属于同一段, 不在这里切 */
        const shownNo = (x: DiffLine) => x.newNo ?? x.oldNo;
        const jump = !!prev && prev.kind !== 'gap' && prev.kind !== 'hunk' && l.kind !== 'gap' && shownNo(l) != null
          && !(l.kind === 'add' && prev.kind === 'del')
          && (() => {
            const skip = l.kind === 'del' ? 'add' : 'del';
            for (let k = i - 1; k >= 0; k--) {
              const p = visible[k]!;
              if (p.kind === 'gap') return false;
              const pn = shownNo(p);
              if (p.kind !== skip && pn != null) return shownNo(l)! > pn + 1;
            }
            return false;
          })();
        const sep = jump ? <div key={`j${i}`} className="nx-diff__gap" /> : null;
        if (l.kind === 'gap') {
          const n = Math.max(1, (l.newNo ?? 0) - (l.oldNo ?? 0) + 1);
          return <div key={`g${i}`} className="nx-diff__gap" title={isZh ? `未改动 ${n} 行` : `${n} unchanged lines`} />;
        }
        /* `@@ -1 +1 @@` / more 行: 对看的人是纯噪声, 行号本来就在每行左边 */
        if (l.kind === 'more') return null;
        /* 段头 (`@@`) 本身不显示; 但不是第一段时, 它就是两段之间的分界 —— 画成隔块 */
        if (l.kind === 'hunk') {
          return visible.slice(0, i).some((p) => p.kind === 'add' || p.kind === 'del' || p.kind === 'ctx')
            ? <div key={`h${i}`} className="nx-diff__gap" />
            : null;
        }
        return (
          <React.Fragment key={`l${i}`}>
            {sep}
            <div className={`nx-diff__line is-${l.kind}`}>
              <span className="nx-diff__no">{l.newNo ?? l.oldNo ?? ''}</span>
              <code className="nx-diff__code">{renderCode(l.text, tokens?.get(i), inline.get(i))}</code>
            </div>
          </React.Fragment>
        );
      })}
      {rest > 0 && (
        <button
          type="button"
          className="nx-diff__more"
          onClick={(e) => { e.stopPropagation(); setShown((n) => n + EXPAND_STEP); }}
        >
          {isZh ? `还有 ${rest} 行` : `${rest} more lines`}
        </button>
      )}
    </div>
  );
};
