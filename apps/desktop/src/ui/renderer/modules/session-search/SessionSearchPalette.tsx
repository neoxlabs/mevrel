
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useDeferredValue,
} from 'react';
import { useEnterTransition } from '../../hooks/useEnterTransition';
import { createPortal } from 'react-dom';
import type { Session } from '../../../shared/ipc';
import { useI18n } from '../../hooks/useI18n';
import './session-search.css';
import { searchSessions, MAX_HITS as SHARED_MAX_HITS, type MatchHit as SharedMatchHit } from '../../../shared/sessionSearch';
import { messageResults, type MessageResponse } from './messageResults';
import { GROUP_LABEL, rankCommands, type PaletteCommand } from './paletteCommands';

interface SessionSearchPaletteProps {
  open: boolean;
  onClose: () => void;
  /** 当前 workspace 的全部 session (含 messages). 由 host 从 runtime.sessions 传入. */
  sessions: Session[];
  /** 用户点了结果 → 切 session. host 应 selectSession(id) + nav 到 agent. */
  onSelect: (sessionId: string) => void;
  /** 11-29 ⌘K 跳转 / 命令 (会话标题 / 项目 / Hub 某家 / 主题与背景配色), 排在消息命中前面 */
  commands?: PaletteCommand[];
  /** 打开时预填的关键词 (侧栏搜索条里点「搜内容」带过来) */
  initialQuery?: string;
}

/* 命中项的形状由 shared/sessionSearch 定义 —— 主进程和这里必须是同一份,
 * 否则"主进程搜出来的"和"本地兜底搜出来的"两条路会长出两种结构。
 * messageRole 在共享类型里是 string (数据库里存什么就是什么), 这里按需窄化渲染。 */
type MatchHit = SharedMatchHit;
const MAX_HITS = SHARED_MAX_HITS;

type PaletteTab = 'all' | 'action' | 'session' | 'project' | 'text';
const TABS: Array<{ id: PaletteTab; zh: string; en: string }> = [
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'action', zh: '操作', en: 'Actions' },
  { id: 'session', zh: '会话', en: 'Chats' },
  { id: 'project', zh: '项目', en: 'Projects' },
  { id: 'text', zh: '消息', en: 'Text' },
];

const G = (d: React.ReactNode) => (
  <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const CMD_ICON: Record<string, React.ReactNode> = {
  'act:new': G(<><path d="M9 2.5H4A1.5 1.5 0 0 0 2.5 4v8A1.5 1.5 0 0 0 4 13.5h8a1.5 1.5 0 0 0 1.5-1.5V7" /><path d="M12 2l2 2-5.5 5.5H6.5v-2z" /></>),
  'act:hub': G(<><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1.2" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1.2" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1.2" /><rect x="9" y="9" width="4.5" height="4.5" rx="1.2" /></>),
  'act:settings': G(<><circle cx="8" cy="8" r="2" /><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" /></>),
};
const GROUP_ICON: Record<string, React.ReactNode> = {
  /* 会话 = 对话气泡 (原来一个空心圆, 一列看着像单选框) */
  session: G(<path d="M3 4.2A1.7 1.7 0 0 1 4.7 2.5h6.6A1.7 1.7 0 0 1 13 4.2v4.6a1.7 1.7 0 0 1-1.7 1.7H7.2L4.5 13v-2.5h0A1.7 1.7 0 0 1 3 8.8Z" />),
  project: G(<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5Z" />),
  port: G(<><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c1.6 1.5 2.4 3.3 2.4 5.5S9.6 12 8 13.5C6.4 12 5.6 10.2 5.6 8S6.4 4 8 2.5" /></>),
  action: G(<path d="M5 8h6M8 5v6" />),
  hub: G(<><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1.2" /><rect x="9" y="9" width="4.5" height="4.5" rx="1.2" /></>),
  theme: G(<><circle cx="8" cy="8" r="5.5" /><path d="M8 2.5v11" /></>),
};

function formatRelative(ts: number, zh: boolean): string {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60_000);
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (min < 1) return zh ? '刚刚' : 'just now';
  if (min < 60) return zh ? `${min} 分钟前` : plural(min, 'minute');
  const h = Math.floor(min / 60);
  if (h < 24) return zh ? `${h} 小时前` : plural(h, 'hour');
  const d = Math.floor(h / 24);
  if (d < 7) return zh ? `${d} 天前` : plural(d, 'day');
  const date = new Date(ts);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export const SessionSearchPalette: React.FC<SessionSearchPaletteProps> = ({
  open,
  onClose,
  sessions,
  onSelect,
  commands,
  initialQuery,
}) => {
  const { isZh } = useI18n();
  const [query, setQuery] = useState(initialQuery ?? '');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<PaletteTab>('all');
  const showMsgs = tab === 'all' || tab === 'text';
  const currentQuery = query.trim();
  const deferredQuery = useDeferredValue(currentQuery);
  const [composing, setComposing] = useState(false);
  const [debouncedQuery, setDebouncedQuery] = useState(currentQuery);
  const [remote, setRemote] = useState<MessageResponse | null>(null);
  const [indexing, setIndexing] = useState(false);
  const cacheRef = useRef<Map<string, SharedMatchHit[]>>(new Map());
  const reqSeqRef = useRef(0);
  const searchRemote = (window as any).neox?.searchSessions;
  const hasRemote = typeof searchRemote === 'function';

  useLayoutEffect(() => {
    if (!open) return;
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    inputRef.current?.focus();
    return () => {
      // Restore Esc/backdrop focus, but don't steal it from a newly opened page.
      if (opener instanceof HTMLElement && opener.isConnected &&
        (document.activeElement === document.body || dialog?.contains(document.activeElement))) opener.focus();
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const seed = (initialQuery ?? '').trim();
    setQuery(initialQuery ?? '');
    setDebouncedQuery(seed);
    setSelectedIdx(0);
    setTab('all');
    setIndexing(false);
    cacheRef.current.clear();
  }, [open, initialQuery]);

  /* 120ms 防抖 + IME 组字期不发 IPC: 打中文拼音或连续输入时只发最终词, 退格命中内存 LRU 瞬出 */
  useEffect(() => {
    if (!open || !showMsgs) return;
    if (!currentQuery) {
      setDebouncedQuery('');
      setRemote(null);
      setIndexing(false);
      return;
    }
    if (composing) return;
    const cached = cacheRef.current.get(currentQuery);
    if (cached) {
      setDebouncedQuery(currentQuery);
      setRemote({ query: currentQuery, hits: cached });
      setIndexing(false);
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(currentQuery), 120);
    return () => window.clearTimeout(timer);
  }, [open, showMsgs, currentQuery, composing]);

  // Search where the data lives; only matching snippets cross IPC. On failure,
  // fall back to local messages, but never to snippets from a previous query.
  useEffect(() => {
    if (!open || !showMsgs || !debouncedQuery || !hasRemote) { setRemote(null); setIndexing(false); return; }
    const cached = cacheRef.current.get(debouncedQuery);
    if (cached) {
      setRemote({ query: debouncedQuery, hits: cached });
      setIndexing(false);
      return;
    }
    let live = true;
    let retryTimer: number | null = null;
    const run = async () => {
      const seq = ++reqSeqRef.current;
      let hits: SharedMatchHit[] | null = null;
      let stillIndexing = false;
      try {
        const res = await searchRemote({ query: debouncedQuery });
        if (res?.ok && Array.isArray(res.hits)) {
          hits = res.hits;
          stillIndexing = Boolean(res.indexing);
        }
      } catch { /* local fallback */ }
      if (!live || seq !== reqSeqRef.current) return;
      if (hits && !stillIndexing) {
        if (cacheRef.current.size >= 30) {
          const oldest = cacheRef.current.keys().next().value;
          if (oldest !== undefined) cacheRef.current.delete(oldest);
        }
        cacheRef.current.set(debouncedQuery, hits);
      }
      setIndexing(stillIndexing);
      setRemote({ query: debouncedQuery, hits });
      /* 首次冷建索引未完时, 后台分片跑完一片后自动静默补刷一次结果 */
      if (stillIndexing) {
        retryTimer = window.setTimeout(() => { if (live) void run(); }, 600);
      }
    };
    void run();
    return () => {
      live = false;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [open, showMsgs, debouncedQuery, hasRemote, searchRemote]);

  const { hits, pending: searching } = useMemo(
    () => messageResults(open && showMsgs ? currentQuery : '', debouncedQuery, remote, hasRemote,
      () => searchSessions(sessions, deferredQuery)),
    [open, showMsgs, currentQuery, debouncedQuery, deferredQuery, remote, hasRemote, sessions],
  );
  /* 命令很便宜 (纯内存打分), 跟着 query 走不用等 deferred; 选中下标前段是命令、后段是消息命中 */
  const cmdHits = useMemo(
    () => (commands?.length && tab !== 'text' ? rankCommands(commands, query, 8, tab === 'all' ? undefined : tab) : []),
    [commands, query, tab],
  );
  const total = cmdHits.length + hits.length;

  /* 选中越界 clamp */
  useEffect(() => {
    if (selectedIdx >= total && total > 0) {
      setSelectedIdx(0);
    }
  }, [total, selectedIdx]);

  /* 选中变化时滚动到可视区 */
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const el = list.querySelector<HTMLElement>(`[data-hit-idx="${selectedIdx}"]`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIdx]);

  const handleConfirm = useCallback((hit: MatchHit | undefined) => {
    if (!hit) return;
    onSelect(hit.sessionId);
    onClose();
  }, [onSelect, onClose]);

  const runCommand = useCallback((c: PaletteCommand | undefined) => {
    if (!c) return;
    onClose();
    /* 先关面板再跑: 切主题 / 开 Hub 这类会动整页, 别让面板跟着闪一帧 */
    window.setTimeout(() => c.run(), 0);
  }, [onClose]);

  const confirmAt = useCallback((idx: number) => {
    if (idx < cmdHits.length) runCommand(cmdHits[idx]);
    else handleConfirm(hits[idx - cmdHits.length]);
  }, [cmdHits, hits, runCommand, handleConfirm]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'Tab') {
      const items = e.currentTarget.querySelectorAll<HTMLElement>('input, button:not([disabled])');
      const first = items[0], last = items[items.length - 1];
      const target = e.shiftKey && e.target === first ? last : !e.shiftKey && e.target === last ? first : null;
      if (target) { e.preventDefault(); target.focus(); }
      return;
    }
    // A focused result or category is a real button: Enter should click *it*,
    // rather than the unrelated highlighted result. Page-wide Enter is never ours.
    if (e.target !== inputRef.current) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Enter') confirmAt(selectedIdx);
      else if (total > 0) setSelectedIdx(i => Math.max(0, Math.min(total - 1, i + (e.key === 'ArrowDown' ? 1 : -1))));
    }
  };

  const entered = useEnterTransition(open);

  if (!open) return null;

  return createPortal(
    <div
      className="neox-sessionsearch-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <div
        className={`neox-sessionsearch nx-in nx-in--modal ${entered ? 'is-in' : ''}`}
        ref={dialogRef}
        role="dialog" aria-modal="true"
        onKeyDown={handleKeyDown}
        aria-label={isZh ? '搜索会话' : 'Search chats'}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="neox-sessionsearch__input-wrap">
          <input
            ref={inputRef}
            type="text"
            className="neox-sessionsearch__input"
            placeholder={isZh ? '搜索' : 'Search'}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setSelectedIdx(0); }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(e) => {
              setComposing(false);
              setQuery(e.currentTarget.value);
            }}
            autoComplete="off"
            spellCheck={false}
          />
          {showMsgs && !searching && currentQuery && (cmdHits.length === 0 || hits.length > 0 || indexing) && (
            <span className="neox-sessionsearch__count">
              {(() => {
                const suffix = indexing ? (isZh ? ' · 索引构建中…' : ' · indexing…') : '';
                const n = hits.length === MAX_HITS ? `${MAX_HITS}+` : String(hits.length);
                /* 上面还列着命令时, 这个数只说消息, 别让「0 条结果」跟一排命中打架 */
                if (cmdHits.length) return `${isZh ? `${n} 条消息` : `${n} message${hits.length === 1 ? '' : 's'}`}${suffix}`;
                return `${isZh ? `${n} 条结果` : `${n} result${hits.length === 1 ? '' : 's'}`}${suffix}`;
              })()}
            </span>
          )}
        </div>
        <div ref={listRef} className="neox-sessionsearch__list">
          {cmdHits.map((c, idx) => (
            <React.Fragment key={c.id}>
              {(idx === 0 || cmdHits[idx - 1].group !== c.group) && (
                <div className="neox-sessionsearch__group">{GROUP_LABEL[c.group][isZh ? 'zh' : 'en']}</div>
              )}
              <button
                type="button"
                data-hit-idx={idx}
                className={`neox-sessionsearch__cmd${idx === selectedIdx ? ' is-active' : ''}`}
                onClick={() => runCommand(c)}
                onFocus={() => setSelectedIdx(idx)}
                onMouseEnter={() => setSelectedIdx(idx)}
              >
                {c.icon
                  ? (c.icon.startsWith('#') || c.icon.includes('gradient')
                    ? <span className="neox-sessionsearch__cmd-sw" style={{ background: c.icon }} />
                    : <img className="neox-sessionsearch__cmd-logo" src={c.icon} alt="" />)
                  : <span className="neox-sessionsearch__cmd-ic">{CMD_ICON[c.id] ?? GROUP_ICON[c.group]}</span>}
                <span className="neox-sessionsearch__cmd-title">{c.title}</span>
                {c.current && <span className="neox-sessionsearch__cmd-cur">✓</span>}
                {c.hint && <span className="neox-sessionsearch__cmd-hint">{c.hint}</span>}
              </button>
            </React.Fragment>
          ))}
          {query.trim() && cmdHits.length > 0 && hits.length > 0 && (
            <div className="neox-sessionsearch__group">{isZh ? '消息' : 'Messages'}</div>
          )}
          {!query.trim() && cmdHits.length === 0 && (
            <div className="neox-sessionsearch__empty">
              <p>{isZh ? '输入关键词搜索所有会话里的消息.' : 'Type to search messages across all your chats.'}</p>
              <p className="neox-sessionsearch__hint">
                {isZh ? '↑↓ 切换 · Enter 打开所在会话 · Esc 关闭' : '↑↓ navigate · Enter open · Esc close'}
              </p>
            </div>
          )}
          {searching && cmdHits.length === 0 && (
            <div className="neox-sessionsearch__empty" role="status" aria-busy="true">
              <p className="neox-text-shimmer">{isZh ? '搜索中…' : 'Searching…'}</p>
            </div>
          )}
          {currentQuery && cmdHits.length === 0 && hits.length === 0 && !searching && (
            <div className="neox-sessionsearch__empty">
              <p>{showMsgs ? (isZh ? `未找到包含 “${query}” 的消息.` : `No messages matching “${query}”.`)
                : (isZh ? `没有与 “${query}” 匹配的结果。` : `No results matching “${query}”.`)}</p>
            </div>
          )}
          {hits.map((hit, idx) => (
            <button
              key={`${hit.sessionId}::${hit.messageId}::${idx}`}
              type="button"
              data-hit-idx={idx + cmdHits.length}
              className={`neox-sessionsearch__row${idx + cmdHits.length === selectedIdx ? ' is-active' : ''}`}
              onClick={() => handleConfirm(hit)}
              onFocus={() => setSelectedIdx(idx + cmdHits.length)}
              onMouseEnter={() => setSelectedIdx(idx + cmdHits.length)}
            >
              <div className="neox-sessionsearch__row-head">
                <span className={`neox-sessionsearch__role neox-sessionsearch__role--${hit.messageRole}`}>
                  {hit.messageRole === 'user' ? (isZh ? '你' : 'You') : hit.messageRole === 'assistant' ? 'AI' : 'sys'}
                </span>
                <span className="neox-sessionsearch__row-title">
                  {hit.sessionName || (isZh ? '未命名会话' : 'Untitled chat')}
                </span>
                <time className="neox-sessionsearch__row-time">{formatRelative(hit.messageTimestamp, isZh)}</time>
              </div>
              <div className="neox-sessionsearch__row-snippet">
                {hit.snippet.slice(0, hit.matchStart)}
                <mark>{hit.snippet.slice(hit.matchStart, hit.matchEnd)}</mark>
                {hit.snippet.slice(hit.matchEnd)}
              </div>
            </button>
          ))}
        </div>
        {commands?.length ? (
          <div className="neox-sessionsearch__tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
                className={`neox-sessionsearch__tab${tab === t.id ? ' is-on' : ''}`}
                onClick={() => { setTab(t.id); setSelectedIdx(0); inputRef.current?.focus(); }}>
                {isZh ? t.zh : t.en}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
};

export default SessionSearchPalette;
