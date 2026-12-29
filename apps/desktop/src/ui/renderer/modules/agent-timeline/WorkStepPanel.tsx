import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { RowStep } from './timelineRows';
import { rowStepId, rowStepStatus, rowStepTitle } from './timelineRows';
import { rowStepWorkRaw } from './workStepRaw';
import { buildWorkStepDetail, workDetailIsEmpty, workDetailFileName, workStepBrief, type WorkDetail, type WorkDetailItem } from './workStepDetail';
import { splitPlainTitle } from './workProgress';
import { FilePathChip } from './FilePathChip';
import NeoxCard from '../../components/NeoxCards';
import webArt from '../../media/clay/act-web.webp';
import './work-step-detail.css';

/* ── 展开状态: 模块级, 重挂载不丢 ─────────────────────────────── */
const openKeys = new Set<string>();

export function useStickyOpen(key: string | undefined): [boolean, () => void] {
  const [open, setOpen] = useState(() => !!key && openKeys.has(key));
  /* key 换了 (同一个组件被复用到另一行) 跟着换 */
  useEffect(() => { setOpen(!!key && openKeys.has(key)); }, [key]);
  const toggle = useCallback(() => {
    setOpen((v) => {
      const next = !v;
      if (key) { if (next) openKeys.add(key); else openKeys.delete(key); }
      return next;
    });
  }, [key]);
  return [open, toggle];
}

/** 测试用 */
export function __resetWorkStepOpenForTests(): void { openKeys.clear(); }

/** 收起时留 160ms 播退场, 再卸掉 —— 折起来的不占 DOM */
function usePresence(open: boolean): { mounted: boolean; leaving: boolean } {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) { setMounted(true); return; }
    const t = window.setTimeout(() => setMounted(false), 160);
    return () => window.clearTimeout(t);
  }, [open]);
  return { mounted: open || mounted, leaving: !open && mounted };
}

export const WorkPop: React.FC<{ open: boolean; className?: string; children: () => React.ReactNode }> = ({ open, className, children }) => {
  const { mounted, leaving } = usePresence(open);
  if (!mounted) return null;
  return <div className={`nx-wsd-pop${leaving ? ' is-leaving' : ''}${className ? ` ${className}` : ''}`}>{children()}</div>;
};

/** 小箭头: 收着朝右, 开了转下 (transform) */
export const WorkCaret: React.FC<{ open: boolean }> = ({ open }) => (
  <svg className={`nx-wsd-caret${open ? ' is-open' : ''}`} viewBox="0 0 12 12" aria-hidden>
    <path d="M4.5 3 7.5 6l-3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const SiteFavicon: React.FC<{ url: string }> = ({ url }) => {
  const [broken, setBroken] = useState(false);
  let origin = '';
  try { const u = new URL(url); if (/^https?:$/.test(u.protocol)) origin = u.origin; } catch { /* 不是网址 */ }
  if (!origin || broken) return <img className="nx-wsd-fav is-generic" src={webArt} alt="" aria-hidden />;
  return (
    <img
      className="nx-wsd-fav" src={`${origin}/favicon.ico`} alt="" loading="lazy" referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      onLoad={(e) => { if (e.currentTarget.naturalWidth < 8) setBroken(true); }}
    />
  );
};

/* ── 一条结果 (条文 / 案例 / 网页 / 问题), 有正文的能再点开 ────────────── */
const ItemRow: React.FC<{ item: WorkDetailItem; zh: boolean }> = ({ item, zh }) => {
  const [open, setOpen] = useState(false);
  /* 看网页: 链接卡 (预览图 + 站点图标 + 标题 + 一句描述, 主进程抓, 跟回答里的链接卡同一个组件) */
  if (item.card && item.url) {
    return <li className="nx-wsd__it is-card"><NeoxCard kind="link" body={JSON.stringify({ url: item.url, title: item.title || undefined, wide: true })} /></li>;
  }
  /* 网页结果: 标题本身是链接 (按钮里不能套链接), 摘要直接摆两行 */
  const hasBody = !!item.body && !item.url;
  const head = (
    <>
      {item.mark && <i className={`nx-wsd__mark is-${item.mark}`} aria-hidden>{item.mark === 'bad' ? '⛔' : item.mark === 'warn' ? '⚠' : '✓'}</i>}
      {item.url && <SiteFavicon url={item.url} />}
      <span className="nx-wsd__it-t">
        {item.url
          ? <a href={item.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{item.title}</a>
          : item.title}
        {item.sub && <span className="nx-wsd__it-s">{item.sub}</span>}
      </span>
      {hasBody && <WorkCaret open={open} />}
    </>
  );
  return (
    <li className={`nx-wsd__it${open ? ' is-open' : ''}`}>
      {hasBody
        ? (
          <button type="button" className="nx-wsd__it-h" aria-expanded={open} onClick={() => setOpen((v) => !v)}
            title={open ? (zh ? '收起' : 'Collapse') : (zh ? '看原文' : 'Show text')}>
            {head}
          </button>
        )
        : <div className="nx-wsd__it-h is-static">{head}</div>}
      {item.url && item.body && <div className="nx-wsd__it-snip">{item.body}</div>}
      {(item.before || item.after) && (
        <div className="nx-wsd__chg">
          {item.before && <del>{item.before}</del>}
          {item.after && <ins>{item.after}</ins>}
        </div>
      )}
      <WorkPop open={open}>{() => <div className="nx-wsd__it-b">{item.body}</div>}</WorkPop>
    </li>
  );
};

/* ── 一次调用的详情 ───────────────────────────────────────── */
export const WorkDetailView: React.FC<{ d: WorkDetail; zh: boolean }> = ({ d, zh }) => {
  const [full, setFull] = useState(false);
  return (
    <div className="nx-wsd">
      {d.failed && <div className="nx-wsd__note is-warn">{zh ? '这一步未完成，请查看后续结果；如仍未解决，可在对话中重试。' : 'This step did not complete. Check subsequent results or ask to retry.'}</div>}
      {d.pending && <div className="nx-wsd__note">{zh ? '正在做, 结果出来就显示在这里' : 'In progress — results will show here'}</div>}
      {d.ask.length > 0 && (
        <dl className="nx-wsd__ask">
          {d.ask.map((a, i) => (
            <React.Fragment key={i}><dt>{a.k}</dt><dd>{a.v}</dd></React.Fragment>
          ))}
        </dl>
      )}
      {d.files.length > 0 && (
        <div className="nx-wsd__files">
          {d.files.map((f) => (
            <span key={f.path} className="nx-wsd__file">
              {f.label && <em>{f.label}</em>}
              <FilePathChip path={f.path} display={workDetailFileName(f.path)} className="nx-wsd__chip" />
            </span>
          ))}
        </div>
      )}
      {d.counts.length > 0 && (
        <div className="nx-wsd__counts">
          {d.counts.map((c, i) => <span key={i} className={`nx-wsd__count${c.mark ? ` is-${c.mark}` : ''}`}>{c.label}</span>)}
        </div>
      )}
      {d.note && <div className="nx-wsd__note">{d.note}</div>}
      {d.items.length > 0 && (
        <ul className="nx-wsd__items">
          {d.items.map((it, i) => <ItemRow key={i} item={it} zh={zh} />)}
          {!!d.more && <li className="nx-wsd__more">{zh ? `还有 ${d.more} 条` : `${d.more} more`}</li>}
        </ul>
      )}
      {d.text && (
        <div className="nx-wsd__text">
          {full && d.textFull ? d.textFull : d.text}
          {d.textFull && (
            <button type="button" className="nx-wsd__all" onClick={() => setFull((v) => !v)}>
              {full ? (zh ? '收起' : 'Show less') : (zh ? '展开全部' : 'Show all')}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

function useStepDetail(step: RowStep, zh: boolean): WorkDetail | undefined {
  const raw = rowStepWorkRaw(step);
  const st = rowStepStatus(step);
  return useMemo(
    () => (raw ? buildWorkStepDetail(raw, zh, st === 'running' || st === 'pending') : undefined),
    [raw, zh, st],
  );
}

/** 这一行能不能点开: 合进来的步骤里有带原始调用的 (老会话 / 合成行没有) */
export function stepsHaveDetail(steps: readonly RowStep[] | undefined): boolean {
  return !!steps?.some((s) => !!rowStepWorkRaw(s));
}

const StepDetail: React.FC<{ step: RowStep; zh: boolean }> = ({ step, zh }) => {
  const d = useStepDetail(step, zh);
  if (!d || workDetailIsEmpty(d)) {
    return <div className="nx-wsd"><div className="nx-wsd__note">{zh ? '这一步没有更多内容' : 'Nothing more to show'}</div></div>;
  }
  return <WorkDetailView d={d} zh={zh} />;
};

/* ── ×N 里的每一次 ───────────────────────────────────────── */
const SubStep: React.FC<{ step: RowStep; zh: boolean; index: number }> = ({ step, zh, index }) => {
  const [open, toggle] = useStickyOpen(`wsd:${rowStepId(step)}`);
  const raw = rowStepWorkRaw(step);
  const obj = splitPlainTitle(rowStepTitle(step)).obj || (raw ? workStepBrief(raw, zh) : '');
  const failed = rowStepStatus(step) === 'failed';
  return (
    <li className={`nx-wsd__sub${open ? ' is-open' : ''}`}>
      <button type="button" className="nx-wsd__sub-h" aria-expanded={open} onClick={toggle}>
        {/* 看网页的每一次: 站点图标代替序号 */}
        {typeof raw?.args?.url === 'string' && /^https?:/.test(raw.args.url)
          ? <SiteFavicon url={raw.args.url} />
          : <span className="nx-wsd__sub-n">{index + 1}</span>}
        <span className="nx-wsd__sub-t">{obj || (zh ? `第 ${index + 1} 次` : `Run ${index + 1}`)}</span>
        {failed && <span className="nx-wsd__sub-f">{zh ? '没成功' : 'failed'}</span>}
        <WorkCaret open={open} />
      </button>
      <WorkPop open={open}>{() => <StepDetail step={step} zh={zh} />}</WorkPop>
    </li>
  );
};

/** 一行展开后的内容: 单次 → 详情; 合并的 → 每一次一行 */
export const WorkLineDetail: React.FC<{ steps: RowStep[]; zh: boolean }> = ({ steps, zh }) => {
  if (steps.length === 1) return <StepDetail step={steps[0]!} zh={zh} />;
  return (
    <ol className="nx-wsd__subs">
      {steps.map((s, i) => <SubStep key={rowStepId(s)} step={s} zh={zh} index={i} />)}
    </ol>
  );
};
