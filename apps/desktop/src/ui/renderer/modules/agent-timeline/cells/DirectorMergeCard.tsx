/**
 * 合并卡 (I-07)。11-26 两轮用户意见:
 *   ①「卡片质感弱爆 … 没有 logo、没有插画 … 右侧空白一大堆 … 信息不足」
 *   ②「无法交互 更多弹窗等交互 缺少 icon 素材 logo 文字过多 无用的比如文件名有屁用 .. 仔细思考放什么合适 有价值」
 *
 * 合并时真正要判断的是: 谁干的、改了多大、和别人有没有碰同一个文件、能不能合。所以一行只放:
 *   官方 logo · 谁 · 改动量条 (+加 −删) · 文件数 · 撞文件 (和别的分支改了同一个文件才出) · 结论。
 * 文件名、分支全名、提交标题收进点开的弹层; 弹层里点文件直接开这条分支对这个文件的差异。
 * 头部按结论给一个动作 (能合 → 合并 / 冲突 → 交回作者), 点了就是替用户在对话里说这句话。
 */

import React from 'react';
import { createPortal } from 'react-dom';
import type { DirectorMergeCardData } from '../types';
import { useI18n } from '../../../hooks/useI18n';
import { hubLogo, HUB_NAME } from '../../agentHub/hubLogos';
import { NeoxIllus } from '../../../media/illus';
import { FileTypeIcon } from '../../../components/FileTypeIcon';
import { CopyIconButton } from '../../../components/CopyIconButton';
import { dispatchHint } from '../../../components/notifyEvents';
import { IconAlert, IconCheck, IconChevronRight, IconFile, IconLink, IconPlay, IconChat, IconDiff } from '../../shell/shellIcons';
import './director-merge.css';

type Step = DirectorMergeCardData['steps'][number];
type Tone = 'ok' | 'bad' | 'idle';

const ST: Record<Step['state'], { zh: string; en: string; tone: Tone }> = {
  clean: { zh: '能合', en: 'Clean', tone: 'ok' },
  merged: { zh: '已合', en: 'Merged', tone: 'ok' },
  conflict: { zh: '冲突', en: 'Conflict', tone: 'bad' },
  skipped: { zh: '没合', en: 'Skipped', tone: 'idle' },
  missing: { zh: '分支不在', en: 'Missing', tone: 'bad' },
  empty: { zh: '没改动', en: 'No changes', tone: 'idle' },
};

/** neox/agent/ext-antigravity-a4ab2f7c → { agent: 'antigravity', tag: 'a4ab2f7c' } (前缀可配置, 只看最后一段) */
export function branchOwner(branch: string): { agent?: string; tag: string } {
  const last = branch.slice(branch.lastIndexOf('/') + 1);
  const m = /^ext-([a-z_]+?)-([0-9a-f]{6,})$/.exec(last);
  return m ? { agent: m[1], tag: m[2] } : { tag: last };
}

/** 每个文件: 加 / 删行数 (旧卡没有 stats 就只有文件名) */
export function stepFiles(s: Step): Array<{ file: string; add: number; del: number }> {
  if (s.stats?.length) return s.stats.map(([file, add, del]) => ({ file, add, del }));
  return [...new Set([...s.files, ...s.conflicts])].map((file) => ({ file, add: -1, del: -1 }));
}

export function stepTotals(s: Step): { add: number; del: number; known: boolean } {
  let add = 0; let del = 0;
  for (const [, a, d] of s.stats ?? []) { add += Math.max(0, a); del += Math.max(0, d); }
  return { add, del, known: !!s.stats?.length };
}

/** 被不止一个分支改到的文件 → 改了它的分支下标。合并前最该知道的风险: 撞同一个文件。 */
export function overlapMap(steps: Step[]): Map<string, number[]> {
  const by = new Map<string, number[]>();
  steps.forEach((s, i) => { for (const f of new Set(s.files)) by.set(f, [...(by.get(f) ?? []), i]); });
  for (const [f, idx] of by) if (idx.length < 2) by.delete(f);
  return by;
}

const fileName = (f: string) => f.split('/').pop() ?? f;
const dirOf = (f: string) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '');

/** 改动量条: 长度 = 这一枝改了多少行 (和卡里最大的一枝比), 绿段加、红段删 —— 谁改得多、是新增还是改写, 一眼比出来 */
const SizeBar: React.FC<{ add: number; del: number; max: number }> = ({ add, del, max }) => {
  const total = add + del;
  const w = total ? Math.max(6, Math.round((total / max) * 100)) : 0;
  return (
    <span className="nx-mg2-bar" aria-hidden>
      <span style={{ width: `${w}%` }}>
        {add > 0 && <i className="is-add" style={{ flexGrow: add }} />}
        {del > 0 && <i className="is-del" style={{ flexGrow: del }} />}
      </span>
    </span>
  );
};

function openBranchDiff(repo: string, base: string, branch: string, file: string, zh: boolean) {
  const api = (window as { neox?: { gitDiffRange?: (c: string, f: string, t: string, p: string) => Promise<string> } }).neox;
  void (api?.gitDiffRange?.(repo, base, branch, file) ?? Promise.resolve('')).then((text) => {
    if (!text) { dispatchHint(zh ? '这个文件在分支上没有差异 (分支可能已删)' : 'No diff for this file (branch may be gone)', 'info'); return; }
    window.dispatchEvent(new CustomEvent('neox:open-surface', {
      detail: { kind: 'diff', title: `${branchOwner(branch).tag} · ${fileName(file)}`, source: { type: 'inline', content: text }, byUser: true },
    }));
  });
}

const say = (text: string) => window.dispatchEvent(new CustomEvent('neox:composer-fill', { detail: { text, send: true } }));

/** 点一行弹出来的详情: 分支全名 + 这一枝干了什么 + 文件 (点开看差异) */
const StepPopover: React.FC<{
  card: DirectorMergeCardData; step: Step; who: string; logo?: string; agent?: string;
  overlaps: Map<string, number[]>; names: string[]; anchor: DOMRect; zh: boolean; onClose: () => void;
}> = ({ card, step, who, logo, agent, overlaps, names, anchor, zh, onClose }) => {
  const ref = React.useRef<HTMLDivElement>(null);
  const [pos, setPos] = React.useState<{ left: number; top: number; up: boolean } | null>(null);
  React.useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 320;
    const w = Math.min(440, window.innerWidth - 24);
    const left = Math.max(12, Math.min(anchor.left + 26, window.innerWidth - w - 12));
    const up = anchor.bottom + 6 + h > window.innerHeight - 12 && anchor.top - 6 - h > 12;
    setPos({ left, top: up ? anchor.top - 6 - h : anchor.bottom + 6, up });
  }, [anchor]);
  React.useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const scroll = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key);
    window.addEventListener('scroll', scroll, true);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); window.removeEventListener('scroll', scroll, true); };
  }, [onClose]);

  const bad = new Set(step.conflicts);
  const files = stepFiles(step).sort((a, b) => Number(bad.has(b.file)) - Number(bad.has(a.file)) || (b.add + b.del) - (a.add + a.del));
  const canDiff = !!card.base && step.state !== 'missing';
  return createPortal(
    <div ref={ref} className={`nx-mg2-pop${pos?.up ? ' is-up' : ''}`} role="dialog" aria-label={who}
      style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}>
      <div className="nx-mg2-pop-hd">
        {logo ? <img className="nx-mg2-logo" src={logo} alt="" data-hub-logo={agent} /> : <i className="nx-mg2-logo is-blank" aria-hidden />}
        <div className="nx-mg2-pop-who">
          <b>{who}</b>
          <code title={step.branch}>{step.branch}</code>
        </div>
        <CopyIconButton getText={() => step.branch} label={zh ? '复制分支名' : 'Copy branch'} />
      </div>
      {step.subject && (
        <div className="nx-mg2-pop-subj" title={step.subject}>
          <IconChat size={13} />
          <span>{step.subject}</span>
          {!!step.commits && step.commits > 1 && <em>×{step.commits}</em>}
        </div>
      )}
      <ul className="nx-mg2-pop-files">
        {files.map((f) => {
          const ov = overlaps.get(f.file)?.filter((i) => names[i] !== who).map((i) => names[i]);
          return (
            <li key={f.file}>
              <button type="button" disabled={!canDiff} className={bad.has(f.file) ? 'is-conflict' : ''}
                title={`${f.file}${ov?.length ? `\n${zh ? '也改了它: ' : 'Also changed by: '}${ov.join(', ')}` : ''}`}
                onClick={() => { openBranchDiff(card.repo, card.base, step.branch, f.file, zh); onClose(); }}>
                {bad.has(f.file) ? <IconAlert size={14} className="nx-mg2-pop-bad" /> : <FileTypeIcon path={f.file} size={14} />}
                <span className="nx-mg2-pop-name">{fileName(f.file)}{dirOf(f.file) && <em>{dirOf(f.file)}</em>}</span>
                {!!ov?.length && <IconLink size={12} className="nx-mg2-pop-ov" />}
                {f.add >= 0 ? <span className="nx-mg2-num"><ins>+{f.add}</ins><del>−{f.del}</del></span> : <span className="nx-mg2-num is-bin">bin</span>}
                {canDiff && <IconDiff size={13} className="nx-mg2-pop-go" />}
              </button>
            </li>
          );
        })}
      </ul>
    </div>,
    document.body,
  );
};

export const DirectorMergeCard: React.FC<{ card: DirectorMergeCardData }> = ({ card }) => {
  const { isZh: zh } = useI18n();
  const [open, setOpen] = React.useState<{ i: number; rect: DOMRect } | null>(null);
  const [acted, setActed] = React.useState(false);
  const close = React.useCallback(() => setOpen(null), []);

  const ok = card.steps.filter((s) => s.state === 'clean' || s.state === 'merged').length;
  const conflictSteps = card.steps.filter((s) => s.state === 'conflict');
  const total = card.steps.filter((s) => s.state !== 'empty').length;
  const merged = card.mode === 'merge';
  const bad = conflictSteps.length > 0 || card.steps.some((s) => s.state === 'missing') || !!card.error;
  const repo = card.repo.split('/').filter(Boolean).pop() ?? card.repo;
  const overlaps = overlapMap(card.steps);
  const owners = card.steps.map((s) => branchOwner(s.branch));
  const names = card.steps.map((s, i) => s.label ?? ((owners[i].agent && (HUB_NAME as Record<string, string>)[owners[i].agent!]) || owners[i].agent || owners[i].tag));
  const sum = card.steps.reduce((a, s) => { const t = stepTotals(s); return { add: a.add + t.add, del: a.del + t.del, known: a.known || t.known }; }, { add: 0, del: 0, known: false });
  const maxLines = Math.max(1, ...card.steps.map((s) => { const t = stepTotals(s); return t.add + t.del; }));

  /* 头部唯一的动作: 能合的预演 → 合并; 冲突 → 交回作者。已合并 / 没东西可合就不给按钮 */
  const action = !acted && !card.error
    ? conflictSteps.length
      ? { icon: <IconChat size={14} />, text: zh ? '交回作者' : 'Send back', tone: 'bad',
          say: zh
            ? `把冲突交回给 ${conflictSteps.map((s) => names[card.steps.indexOf(s)]).join('、')}: 在自己的分支上解决 ${conflictSteps.flatMap((s) => s.conflicts).slice(0, 5).join(', ')} 后再预演合并。`
            : `Send the conflict back to ${conflictSteps.map((s) => names[card.steps.indexOf(s)]).join(', ')}: resolve ${conflictSteps.flatMap((s) => s.conflicts).slice(0, 5).join(', ')} on their branch, then preview the merge again.` }
      : !merged && ok > 0 && !bad
        ? { icon: <IconPlay size={13} />, text: zh ? '合并' : 'Merge', tone: 'ok', say: zh ? '按预演的顺序合并吧。' : 'Go ahead and merge in that order.' }
        : null
    : null;

  return (
    <div className={`nx-mg2 is-${card.mode} is-${bad ? 'bad' : 'ok'}`}>
      <div className="nx-mg2-hd">
        <img className="nx-mg2-art" src={NeoxIllus.git} alt="" draggable={false} />
        <div className="nx-mg2-title">
          <div className="nx-mg2-line1">
            <b>{merged ? (zh ? '已合并' : 'Merged') : (zh ? '合并预演' : 'Merge preview')}</b>
            <span className={`nx-mg2-pill is-${bad ? 'bad' : 'ok'}`}
              title={!bad ? (overlaps.size ? (zh ? `有 ${overlaps.size} 个文件被多个分支改过, 已自动合好` : `${overlaps.size} file(s) touched by several branches, merged cleanly`) : (zh ? '各分支改的文件互不重叠' : 'Branches touch disjoint files')) : undefined}>
              {bad ? <IconAlert size={12} /> : <IconCheck size={12} />}
              {conflictSteps.length ? conflictSteps.flatMap((s) => s.conflicts).length || conflictSteps.length : `${ok}/${total}`}
            </span>
          </div>
          <div className="nx-mg2-line2" title={card.repo}>
            <span>{repo}</span>
            {card.base && <><i aria-hidden>·</i><code>{card.base.slice(0, 7)}</code></>}
            {sum.known && <span className="nx-mg2-sum"><i aria-hidden>·</i><span className="nx-mg2-num"><ins>+{sum.add}</ins><del>−{sum.del}</del></span></span>}
          </div>
        </div>
        {action && (
          <button type="button" className={`nx-mg2-act is-${action.tone}`} onClick={() => { setActed(true); say(action.say); }} title={action.say}>
            {action.icon}<span>{action.text}</span>
          </button>
        )}
      </div>

      {card.steps.length > 0 && (
        <div className="nx-mg2-seg" aria-hidden>
          {card.steps.map((s) => {
            const t = stepTotals(s);
            return <i key={s.branch} className={`is-${ST[s.state].tone}`} style={{ flexGrow: t.known ? Math.max(1, (t.add + t.del) / maxLines * 4) : 1 }} />;
          })}
        </div>
      )}

      <ol className="nx-mg2-rows">
        {card.steps.map((s, i) => {
          const st = ST[s.state];
          const own = owners[i];
          const logo = hubLogo(own.agent);
          const t = stepTotals(s);
          const nFiles = new Set([...s.files, ...s.conflicts]).size;
          const ov = [...overlaps.entries()].filter(([, idx]) => idx.includes(i));
          const isOpen = open?.i === i;
          return (
            <li key={s.branch} style={{ animationDelay: `${i * 50}ms` }} className="nx-mg2-li">
              <button type="button" className={`nx-mg2-row is-${st.tone}${isOpen ? ' is-open' : ''}`} aria-expanded={isOpen}
                disabled={!nFiles} title={s.subject}
                onClick={(e) => setOpen(isOpen ? null : { i, rect: e.currentTarget.getBoundingClientRect() })}>
                {logo
                  ? <img className="nx-mg2-logo" src={logo} alt="" draggable={false} data-hub-logo={own.agent} />
                  : <i className="nx-mg2-logo is-blank" aria-hidden />}
                <b className="nx-mg2-who">{names[i]}</b>
                <span className="nx-mg2-size">
                  {t.known && <span className="nx-mg2-num"><ins>+{t.add}</ins><del>−{t.del}</del></span>}
                  {t.known && <SizeBar add={t.add} del={t.del} max={maxLines} />}
                </span>
                <span className="nx-mg2-meta">
                  {nFiles > 0 && <span className="nx-mg2-count" title={zh ? `${nFiles} 个文件` : `${nFiles} files`}><IconFile size={13} />{nFiles}</span>}
                  {ov.length > 0 && (
                    <span className="nx-mg2-ov" title={(zh ? '和别的分支改了同一个文件:\n' : 'Same file changed by another branch:\n') + ov.map(([f]) => f).join('\n')}>
                      <IconLink size={12} />{ov.length}
                    </span>
                  )}
                </span>
                <span className={`nx-mg2-st is-${st.tone}`}>
                  <i aria-hidden />
                  {zh ? st.zh : st.en}
                  {s.commit && <code title={s.commit}>{s.commit.slice(0, 7)}</code>}
                </span>
                <IconChevronRight size={14} className="nx-mg2-chev" />
              </button>
              {isOpen && open && (
                <StepPopover card={card} step={s} who={names[i]} logo={logo} agent={own.agent}
                  overlaps={overlaps} names={names} anchor={open.rect} zh={zh} onClose={close} />
              )}
            </li>
          );
        })}
      </ol>

      {card.error
        ? <div className="nx-mg2-note"><IconAlert size={13} />{card.summary || card.error}</div>
        : conflictSteps.flatMap((s) => s.conflicts.map((f) => {
            /* 冲突一行: 哪个文件 · 谁和谁撞了 (改过它的、排在前面的分支 ⇄ 冲突的这一枝) —— 不再念一整句话 */
            const i = card.steps.indexOf(s);
            const others = (overlaps.get(f) ?? []).filter((j) => j !== i && j < i);
            const face = (j: number) => {
              const lg = hubLogo(owners[j].agent);
              return <span key={j} className="nx-mg2-face">{lg ? <img src={lg} alt="" data-hub-logo={owners[j].agent} /> : null}<span>{names[j]}</span></span>;
            };
            return (
              <div key={`${s.branch}:${f}`} className="nx-mg2-note" title={card.summary}>
                <IconAlert size={13} />
                <button type="button" className="nx-mg2-cf" onClick={() => openBranchDiff(card.repo, card.base, s.branch, f, zh)}>
                  <FileTypeIcon path={f} size={13} />{f}
                </button>
                <span className="nx-mg2-vs">{others.map(face)}{others.length > 0 && <i aria-hidden>⇄</i>}{face(i)}</span>
              </div>
            );
          }))}
    </div>
  );
};

export default DirectorMergeCard;
