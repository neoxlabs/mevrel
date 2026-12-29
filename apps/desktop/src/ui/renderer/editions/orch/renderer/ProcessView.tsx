import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import TerminalPanel from '../../../modules/terminal/components/TerminalPanel';
import TimelineTextRenderer from '../../../modules/agent-timeline/TimelineTextRenderer';
import { AGENT_NAME, agentLogo } from './agentLogos';
import { createPortal } from 'react-dom';
import { IconSend, IconStop } from '../../../modules/shell/shellIcons';
import { useComposerStylePreference } from '../../../modules/agent-timeline/timelinePreferences';
import { OrchComposerModelSlot } from './ComposerModelSlot';
import { useMenuKeys } from './menuKeys';
import { ProcDot } from './ProcDot';
import { bindingOf, focusOf, getTranscript, markExited, setFocus, showInRight, subscribeBindings, subscribeTranscripts, watchTranscript, type OrchBinding, type OrchTranscriptItem } from './orchStore';

type View = 'timeline' | 'terminal';
/* 每个进程停在哪个视图 —— 共享出去: 主卡显示子进程时, 左上那个「时间线 / 终端」也改它 */
const views = new Map<string, View>();
const viewListeners = new Set<() => void>();
export const getProcView = (id: string): View => views.get(id) ?? 'timeline';
export function setProcView(id: string, v: View): void { views.set(id, v); for (const l of viewListeners) l(); }
export function subscribeProcView(cb: () => void): () => void { viewListeners.add(cb); return () => viewListeners.delete(cb); }
/* 进程 → PTY id (写输入用); PTY 还没起来时先排队 */
const ptyOf = new Map<string, string>();
const pending = new Map<string, string[]>();

type NeoxTermApi = {
  terminalWrite?: (id: string, data: string) => Promise<unknown>;
  onTerminalData?: (cb: (e: { sessionId: string; data: string }) => void) => unknown;
};
const neox = () => (window as unknown as { neox?: NeoxTermApi }).neox;

const ASKING = /trust (this|the) folder|do you trust|yes, i trust|press enter to continue|sign in|log ?in to|select (a|your) (theme|login)/i;
/* 输入框画出来了: Claude「❯ 」、Codex「› 」, 后面跟的是空输入或占位提示 */
const PROMPT = /(^|[\r\n])\s*[❯›]\s/;
const stripAnsi =(s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
const procOfPty = new Map<string, string>();
const outTail = new Map<string, string>();
const lastOutAt = new Map<string, number>();
const ready = new Set<string>();
let dataSubscribed = false;function ensureDataSub(): void {
  if (dataSubscribed) return;
  const api = neox();
  if (!api?.onTerminalData) return;
  dataSubscribed = true;
  api.onTerminalData((e) => {
    const proc = procOfPty.get(e.sessionId);
    if (!proc) return;
    outTail.set(proc, ((outTail.get(proc) ?? '') + stripAnsi(e.data)).slice(-4000));
    lastOutAt.set(proc, Date.now());
    detectCliAsk(proc);
  });
}

/* ── 终端里的 CLI 在问权限 (Claude「Do you want to proceed?」/ Codex「Would you like to run the following command?」) ──
 * 时间线视图上挂一条跟 Neox 审批卡同样子的条: 允许 / 一直允许 / 拒绝 = 替人在终端里按对应的键。
 * 条只在看到提示的那一刻出现; 回答了、或终端里已经接着往下走了 (提示不在最后一屏) 就收掉。 */
export interface CliAsk { kind: 'shell' | 'edit'; detail: string; keys: { once: string; always?: string; deny: string } }
const cliAsk = new Map<string, CliAsk>();
const askListeners = new Set<() => void>();
const askEmit = () => { for (const l of askListeners) l(); };
/* 终端屏幕 (xterm 缓冲) —— Codex / Claude 都是整屏重绘的 TUI, 原始输出流是光标跳来跳去的碎片, 只有屏幕上的字是干净的 */
const screenOf = new Map<string, () => string>();
const askTimer = new Map<string, number>();
const ASK_LINE = /(Do you want to (proceed|make this edit|create|overwrite|run)[^?]*\?|Would you like to (run the following command|make the following edits|allow)[^?]*\?)/i;

/** 从屏幕上认: 提示那一行 + 下面的选项; 命令 / 文件取提示上方那块 (Codex「$ 命令」, Claude「Bash command」下一行) */
export function parseCliAsk(screen: string): CliAsk | undefined {
  const lines = screen.split('\n').map((l) => l.replace(/[│╭╮╰╯─┃]/g, ' ').replace(/\s+$/, ''));
  const at = lines.findIndex((l) => ASK_LINE.test(l));
  if (at < 0) return undefined;
  /* 选项: 「1. …」开头一项, 缩进的续行 (长选项折行) 接到上一项后面 */
  const opts: string[] = [];
  const below: string[] = [];
  for (const raw of lines.slice(at + 1)) {
    const l = raw.trim();
    if (/^[❯›>]?\s*\d+\.\s/.test(l)) opts.push(l.replace(/^[❯›>]\s*/, ''));
    else if (opts.length && l && !/^Press /i.test(l)) opts[opts.length - 1] += ` ${l}`;
    else if (!opts.length && l) below.push(l);
  }
  if (!opts.length) return undefined; /* 只有提问没有选项 = 已经答过、屏幕上残留的那句 */
  const ask = lines[at]!;
  const edit = /edit|create|overwrite|make the following edits/i.test(ask);
  const above = lines.slice(Math.max(0, at - 12), at).map((l) => l.trim()).filter(Boolean);
  /* Codex 把命令写在提问下面 (「$ 命令」), Claude 写在上面 */
  const dollar = below.find((l) => l.startsWith('$ ')) ?? [...above].reverse().find((l) => l.startsWith('$ '));
  const bashIdx = above.findIndex((l) => /^Bash command$/i.test(l));
  const fileInAsk = /to ([^\s?]+\.\w+)\?/.exec(ask)?.[1];
  const detail = edit
    ? (fileInAsk ?? [...below, ...above.reverse()].find((l) => /[\w-]+\.\w+/.test(l)) ?? '')
    : (dollar?.slice(2) ?? (bashIdx >= 0 ? above[bashIdx + 1] : '') ?? '');
  /* 选项后面括号里的字母就是快捷键 (Codex: y / p / esc); 没写就按序号 (Claude: 1 / 2) */
  const keyOf = (line: string | undefined, idx: number) => {
    const k = /\(([a-z]|esc)\)\s*$/i.exec(line ?? '')?.[1];
    return k ? (k.toLowerCase() === 'esc' ? '\x1b' : k) : String(idx + 1);
  };
  const denyIdx = opts.findIndex((l) => /\bNo\b/.test(l));
  return {
    kind: edit ? 'edit' : 'shell',
    detail: detail.slice(0, 300),
    keys: {
      once: keyOf(opts[0], 0),
      always: opts.length >= 3 && denyIdx !== 1 ? keyOf(opts[1], 1) : undefined,
      deny: denyIdx >= 0 ? keyOf(opts[denyIdx], denyIdx) : '\x1b',
    },
  };
}

function detectCliAsk(proc: string): void {
  /* 输出一阵一阵来, 停 120ms 再看屏幕 (TUI 一次重绘分好几块写) */
  const t = askTimer.get(proc);
  if (t) window.clearTimeout(t);
  askTimer.set(proc, window.setTimeout(() => {
    askTimer.delete(proc);
    const next = parseCliAsk(screenOf.get(proc)?.() ?? '');
    const prev = cliAsk.get(proc);
    if (!next && !prev) return;
    if (next && prev && next.detail === prev.detail && next.kind === prev.kind) return;
    if (next) cliAsk.set(proc, next); else cliAsk.delete(proc);
    askEmit();
  }, 120));
}

/** 替人在终端里按那个选项的键 */
function answerCliAsk(proc: string, answer: 'once' | 'always' | 'deny'): void {
  const ask = cliAsk.get(proc);
  const pty = ptyOf.get(proc);
  if (!ask || !pty) return;
  const key = answer === 'deny' ? ask.keys.deny : answer === 'always' ? (ask.keys.always ?? ask.keys.once) : ask.keys.once;
  void neox()?.terminalWrite?.(pty, key);
  cliAsk.delete(proc);
  askEmit();
}

function writeNow(pty: string, payload: string): void {
  void neox()?.terminalWrite?.(pty, payload);
  window.setTimeout(() => { void neox()?.terminalWrite?.(pty, '\r'); }, 60);
}

const flushing = new Set<string>();
function flushWhenReady(procId: string): void {
  if (flushing.has(procId)) return;
  flushing.add(procId);
  const started = Date.now();
  let askedAt = 0;
  const tick = () => {
    const pty = ptyOf.get(procId);
    const q = pending.get(procId);
    if (!q?.length) { flushing.delete(procId); return; }
    if (Date.now() - started > 120_000) { flushing.delete(procId); return; } /* 两分钟还没好: 话留在队里, 不硬塞 */
    const last = lastOutAt.get(procId) ?? 0;
    const recent = (outTail.get(procId) ?? '').slice(-600);
    if (pty && last) {
      if (ASKING.test(recent) && (!askedAt || last <= askedAt + 400)) {
        if (!askedAt) { askedAt = Date.now(); setProcView(procId, 'terminal'); }
      } else if (PROMPT.test(recent) || Date.now() - last > 1200) {
        /* 看到输入提示符就算好了 —— Claude 待机时也在不停发控制序列 (光标 / 查询), 等「安静」永远等不到 */
        pending.delete(procId);
        ready.add(procId);
        flushing.delete(procId);
        q.forEach((p, i) => window.setTimeout(() => writeNow(pty, p), i * 300));
        return;
      }
    }
    window.setTimeout(tick, 300);
  };
  tick();
}

function sendToCli(procId: string, text: string): void {
  /* bracketed paste: 整段当一次粘贴 (多行不会被拆成多次提交), 再单独一个回车提交 */
  const payload = `\x1b[200~${text}\x1b[201~`;
  const pty = ptyOf.get(procId);
  if (pty && ready.has(procId)) { writeNow(pty, payload); return; }
  pending.set(procId, [...(pending.get(procId) ?? []), payload]);
  flushWhenReady(procId);
}

/** 给某个进程发一句 (还没起来就排队, 等它能接输入了再送) —— 新拉一家时带的起手话走这里 */
export function queueToProc(procId: string, text: string): void {
  const t = text.trim();
  if (t) sendToCli(procId, t);
}

export interface ProcPeer { sessionId: string; agent: string; name: string; lead: boolean }

/**
 * 交接: 把一段结果交给同一任务里的另一个进程 (协作的核心: 一家写, 另一家审)。
 *   交给 CLI 进程 → 直接粘进去发出去, 右卡切到它 (没开过就顺便起来)
 *   交给主会话     → 填进主卡输入框, 人看一眼再发 (主会话可能是 Neox 自己, 不替人按发送)
 */
export function handOff(parentId: string, from: string, text: string, to: ProcPeer, zh: boolean): void {
  const msg = zh ? `请审查 ${from} 的这段结果, 指出问题和改进:\n\n${text}` : `Please review this result from ${from} and point out issues:\n\n${text}`;
  if (to.lead) {
    setFocus(parentId, parentId);
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('neox:composer-fill', { detail: { text: msg, focus: true } })), 60);
    return;
  }
  sendToCli(to.sessionId, msg);
  if (focusOf(parentId) !== to.sessionId) showInRight(parentId, to.sessionId);
}

export const ProcessView: React.FC<{ proc: OrchBinding; name: string; zh: boolean; visible: boolean; parentId?: string; peers?: ProcPeer[] }> = ({ proc, name, zh, visible, parentId, peers = [] }) => {
  const id = proc.sessionId;
  const [handMenu, setHandMenu] = useState<DOMRect | null>(null);
  const view = useSyncExternalStore(subscribeProcView, () => getProcView(id));
  /* 会话记录: orchStore 统一轮询 (挂着就 watch, 看不见也在跟状态); 这里只订阅 */
  const tr = useSyncExternalStore(subscribeTranscripts, () => getTranscript(id) ?? null);
  useEffect(() => watchTranscript(id, zh), [id, zh]);
  const ask = useSyncExternalStore((cb) => { askListeners.add(cb); return () => askListeners.delete(cb); }, () => cliAsk.get(id));
  const [draft, setDraft] = useState('');
  const [composerStyle] = useComposerStylePreference();
  const minimal = composerStyle === 'minimal';
  const [sentAt, setSentAt] = useState(0);
  const [sentText, setSentText] = useState('');
  const [gen, setGen] = useState(0);
  const feedRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const setView = (v: View) => setProcView(id, v);

  /* 新内容到了: 在底部就跟着滚 */
  useLayoutEffect(() => {
    const el = feedRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [tr?.items.length, tr?.running, sentAt]);

  const onPty = useCallback((ptyId: string) => {
    /* 新起的 PTY (第一次 / 重新打开): 重新看它什么时候能接输入 */
    ensureDataSub();
    markExited(id, false);
    ptyOf.set(id, ptyId);
    procOfPty.set(ptyId, id);
    ready.delete(id);
    outTail.delete(id);
    lastOutAt.delete(id);
    if (pending.get(id)?.length) flushWhenReady(id);
  }, [id]);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    sendToCli(id, text);
    setDraft('');
    setSentText(text);
    setSentAt(Date.now());
    stick.current = true;
  };

  /* 停止 = 跟在 CLI 里按 Esc 一样 (Codex / Claude Code 都是 Esc 打断当前这一轮) */
  const interrupt = () => {
    const pty = ptyOf.get(id);
    if (pty) void neox()?.terminalWrite?.(pty, '\x1b');
  };

  const items = tr?.items ?? [];
  /* 发出去到记录里出现之间, 先挂一条「正在发」 */
  const lastUser = [...items].reverse().find((i) => i.kind === 'user');
  const optimistic = sentAt > 0 && (!lastUser?.at || lastUser.at < sentAt - 1000);
  const running = !!tr?.running || !!optimistic;

  /* 胶囊里换了模型 / 推理档 / 快速档: CLI 的这些只在启动时定, 所以空闲时重开一次 (启动器带上新参数, 续同一个会话);
   * 正在跑就等这一轮跑完再重开, 不打断它 */
  const modelKey = useSyncExternalStore(subscribeBindings, () => {
    const b = bindingOf(id);
    return `${b?.model ?? ''}|${b?.effort ?? ''}|${b?.serviceTier ?? ''}`;
  });
  const appliedKey = useRef(modelKey);
  useEffect(() => {
    if (modelKey === appliedKey.current || running) return;
    appliedKey.current = modelKey;
    if (!ptyOf.has(id)) return; /* 还没起过: 第一次起就会带上 */
    ptyOf.delete(id);
    setGen((g) => g + 1);
  }, [modelKey, running, id]);
  const logo = agentLogo(proc.agent);
  let lastReplyIdx = -1;
  for (let k = items.length - 1; k >= 0; k--) if (items[k]!.kind === 'assistant') { lastReplyIdx = k; break; }
  const lastReply = lastReplyIdx >= 0 ? (items[lastReplyIdx] as { text: string }).text : '';

  return (
    <div className={`orch-proc${visible ? ' is-on' : ''}`} data-view={view}>
      <div className="orch-proc__bar">
        <span className="orch-proc__who">
          {logo && <img src={logo} alt="" draggable={false} />}
          <span>{name}</span>
          <ProcDot id={id} zh={zh} overrideRunning={running} />
        </span>
        <div className="orch-viewseg orch-viewseg--inline" role="tablist">
          <span className={`orch-viewseg__thumb is-${view}`} aria-hidden />
          <button type="button" role="tab" aria-selected={view === 'timeline'} className={view === 'timeline' ? 'is-on' : ''} onClick={() => setView('timeline')}>{zh ? '时间线' : 'Timeline'}</button>
          <button type="button" role="tab" aria-selected={view === 'terminal'} className={view === 'terminal' ? 'is-on' : ''} onClick={() => setView('terminal')}>{zh ? '终端' : 'Terminal'}</button>
        </div>
      </div>

      <div className="orch-proc__stage">
        {/* 进程本体: PTY 一直开着 (时间线视图时藏起来, 不卸载) */}
        <div className={`orch-proc__term${view === 'terminal' ? ' is-on' : ''}`} aria-hidden={view !== 'terminal'}>
          {/* 退出了给一个出路: 重新打开 = 换 key 重挂, 启动器用同一个会话 id 续上 */}
          <TerminalPanel key={gen} ref={(h) => { if (h) { screenOf.set(id, () => h.screenText(40)); detectCliAsk(id); } }} height="100%" theme="light" transparent active={visible}
            launcher={{ name: 'orch', arg: id }} onSessionCreated={onPty} answerColorQueries={proc.agent !== 'claude_code'}
            onSessionDestroyed={() => markExited(id, true)}
            exitMessage={zh ? `${name} 已退出` : `${name} exited`}
            exitActions={[{ label: zh ? '重新打开' : 'Reopen', primary: true, onClick: () => { ptyOf.delete(id); setGen((g) => g + 1); } }]} />
        </div>

        <div className={`orch-proc__tl${view === 'timeline' ? ' is-on' : ''}`} aria-hidden={view !== 'timeline'}>
          <div ref={feedRef} className="orch-proc__feed" onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}>
            {items.length === 0 && !optimistic && (
              <div className="orch-proc__empty">
                {logo && <img src={logo} alt="" draggable={false} />}
                <span>{AGENT_NAME[proc.agent] ?? proc.agent}</span>
              </div>
            )}
            {items.map((it, i) => it.kind === 'tool' ? (
              /* 连续的工具调用折成一组, 由组里第一条负责画; 后面几条跳过 */
              i > 0 && items[i - 1]!.kind === 'tool' ? null : (
                <ToolGroup key={i} tools={collectTools(items, i)} zh={zh} cwd={proc.cwd} live={running && toolsRunToEnd(items, i)} />
              )
            ) : it.kind === 'user' ? (
              <div key={i} className="atl-msg is-user orch-proc__msg">
                <div className="atl-msg__text atl-msg__text--user"><div className="atl-msg__plain">{it.text}</div></div>
              </div>
            ) : it.kind === 'assistant' ? (
              <div key={i} className="atl-msg is-assistant orch-proc__msg">
                <div className="atl-msg__body"><div className="atl-msg__text"><div><TimelineTextRenderer content={it.text} instant /></div></div></div>
                {/* 最后一段回复下面: 交给同一任务里的另一个进程审 (跑完才给) */}
                {i === lastReplyIdx && !running && parentId && peers.length > 0 && (
                  <div className="orch-proc__acts">
                    <button type="button" className="orch-proc__act" onClick={(e) => setHandMenu(e.currentTarget.getBoundingClientRect())}>
                      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" /></svg>
                      <span>{zh ? '交给…' : 'Hand off…'}</span>
                    </button>
                  </div>
                )}
              </div>
            ) : null)}
            {/* 终端里的 CLI 在问权限: 跟 Mevrel 审批卡同一个样子, 在这里直接答 */}
            {ask && (
              <div className="atl-approve atl-approve--medium orch-cliask" role="alertdialog" aria-label={zh ? '工具审批' : 'Tool approval'}>
                <div className="atl-approve__line">
                  <span className="atl-approve__icon" aria-hidden>
                    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M8 1.8 13 3.6v4.2c0 3-2.1 5.2-5 6.4-2.9-1.2-5-3.4-5-6.4V3.6L8 1.8Z" /><path d="M5.9 7.9 7.4 9.4l2.9-3" /></svg>
                  </span>
                  <span className="atl-approve__action">{ask.kind === 'edit' ? (zh ? '修改文件' : 'Edit file') : (zh ? '执行命令' : 'Run command')}</span>
                  {ask.detail && <span className="atl-approve__cmd" title={ask.detail}><span className="atl-approve__cmd-tail">{ask.detail}</span></span>}
                  <span className="atl-approve__spacer" />
                  <button type="button" className="atl-approve__btn atl-approve__btn--deny" onClick={() => answerCliAsk(id, 'deny')}>{zh ? '拒绝' : 'Deny'}</button>
                  {ask.keys.always && <button type="button" className="atl-approve__btn" onClick={() => answerCliAsk(id, 'always')}>{zh ? '一直允许' : 'Always'}</button>}
                  <button type="button" className="atl-approve__btn atl-approve__btn--approve" onClick={() => answerCliAsk(id, 'once')}>{zh ? '允许' : 'Allow'}</button>
                </div>
              </div>
            )}
            {/* 这一轮出错了: 一行说清楚, 原文悬停看 */}
            {!running && tr?.error && (
              <div className="orch-proc__err" role="status" title={tr.error}>
                <span className="orch-proc__dot is-error" aria-hidden />
                <span>{friendlyError(tr.error, zh)}</span>
              </div>
            )}
            {optimistic && sentText && (
              <div className="atl-msg is-user orch-proc__msg is-pending">
                <div className="atl-msg__text atl-msg__text--user"><div className="atl-msg__plain">{sentText}</div></div>
              </div>
            )}
            {running && (
              <div className="orch-proc__running">
                {logo && <img src={logo} alt="" draggable={false} />}
                <span>{zh ? '正在处理' : 'Working'}</span>
              </div>
            )}
          </div>

          {handMenu && parentId && createPortal(
            <HandMenu anchor={handMenu} zh={zh} peers={peers}
              onPick={(p) => { setHandMenu(null); handOff(parentId, name, lastReply, p, zh); }}
              onClose={() => setHandMenu(null)} />,
            document.body,
          )}
          {/* 输入框跟主卡同一套 (atl-composer 的结构和样式): 输入区 + 底栏右侧 [这家的模型胶囊] [发送 / 停止];
            * 内容不同 —— 模型 / 推理档是这家 CLI 自己的, 改了在空闲时重开 CLI 带上新参数 (续同一个会话) */}
          <div className={[
            'atl-composer orch-proc__composer',
            running ? 'is-streaming' : '',
            /* 跟主卡同一个偏好: 简约 = 单行药丸, 有换行才展开成卡片 */
            minimal ? 'atl-composer--minimal' : '',
            minimal && draft.trim() && draft.includes('\n') ? 'is-expanded' : '',
          ].filter(Boolean).join(' ')}>
            <div className="atl-composer__boxwrap">
              <div className="atl-composer__box">
                <div className="atl-composer__input-wrap">
                  <textarea
                    className="atl-composer__input"
                    rows={1}
                    value={draft}
                    placeholder={zh ? `给 ${name} 发消息` : `Message ${name}`}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
                    }}
                  />
                </div>
                <div className="atl-composer__actions">
                  <div className="atl-composer__tools" />
                  <div className="atl-composer__right">
                    <OrchComposerModelSlot sessionId={id} zh={zh} stamp={false} />
                    {running && !draft.trim() ? (
                      <button type="button" className="atl-composer__stop" onClick={interrupt} aria-label={zh ? '停止' : 'Stop'} title={zh ? '停止' : 'Stop'}>
                        <IconStop size={14} />
                      </button>
                    ) : (
                      <button type="button" className="atl-composer__send" disabled={!draft.trim()} onClick={send} aria-label={zh ? '发送' : 'Send'} title={zh ? '发送 (Enter)' : 'Send (Enter)'}>
                        <IconSend size={12} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

type ToolItem = Extract<OrchTranscriptItem, { kind: 'tool' }>;

/** 从 start 起连续的工具调用 */
function collectTools(items: OrchTranscriptItem[], start: number): ToolItem[] {
  const out: ToolItem[] = [];
  for (let k = start; k < items.length && items[k]!.kind === 'tool'; k++) out.push(items[k] as ToolItem);
  return out;
}
/** 这一组一直连到记录末尾 (= 正在跑的那一组, 展开显示最新一步) */
function toolsRunToEnd(items: OrchTranscriptItem[], start: number): boolean {
  for (let k = start; k < items.length; k++) if (items[k]!.kind !== 'tool') return false;
  return true;
}

/** 上游报错 → 一句人话 (原文在悬停里) */
function friendlyError(raw: string, zh: boolean): string {
  const s = raw.toLowerCase();
  if (/rate.?limit|429|quota|usage limit|exceeded/.test(s)) return zh ? '额度用完或请求太频繁，稍后再试' : 'Usage limit reached. Try again later.';
  if (/overload|529|503|unavailable/.test(s)) return zh ? '服务繁忙，稍后再试' : 'Service is busy. Try again later.';
  if (/auth|401|403|login|credential|api key/.test(s)) return zh ? '登录失效，请在终端里重新登录' : 'Sign-in expired. Sign in again in the terminal.';
  if (/network|timeout|timed out|econn|enotfound|socket/.test(s)) return zh ? '网络连不上，稍后再试' : 'Network error. Try again later.';
  return zh ? '这一轮没完成' : 'This turn did not finish';
}

const abs = (p: string, cwd?: string) => (p.startsWith('/') || !cwd ? p : `${cwd.replace(/\/$/, '')}/${p.replace(/^\.\//, '')}`);

const ToolIcon: React.FC<{ t: ToolItem }> = ({ t }) => (t.edit ? (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M10.5 2.5 13.5 5.5 6 13H3v-3z" /></svg>
) : t.path ? (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4 2h5l3 3v9H4z" /><path d="M9 2v3h3" /></svg>
) : (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="2" y="3" width="12" height="10" rx="2" /><path d="m5 7 2 1.5L5 10M8.5 10.5H11" /></svg>
));

/** 一行工具: 读 / 改文件的可以点开文件 */
const ToolRow: React.FC<{ t: ToolItem; cwd?: string }> = ({ t, cwd }) => {
  const open = t.path ? () => window.dispatchEvent(new CustomEvent('neox:open-path', { detail: { path: abs(t.path!, cwd) } })) : undefined;
  return open ? (
    <button type="button" className="orch-proc__tool is-link" title={abs(t.path!, cwd)} onClick={open}>
      <ToolIcon t={t} /><span>{t.title}</span>
    </button>
  ) : (
    <div className="orch-proc__tool" title={t.title}><ToolIcon t={t} /><span>{t.title}</span></div>
  );
};

/**
 * 连续的工具调用: 一条就直接画; 两条以上折成「执行了 N 步 · 最后一步」, 点开展开 (弹性长出来)。
 * 正在跑的那一组 (连到记录末尾) 摘要跟着最新一步走。
 */
const ToolGroup: React.FC<{ tools: ToolItem[]; zh: boolean; cwd?: string; live: boolean }> = ({ tools, zh, cwd, live }) => {
  const [open, setOpen] = useState(false);
  if (tools.length === 1) return <ToolRow t={tools[0]!} cwd={cwd} />;
  const last = tools[tools.length - 1]!;
  const edits = tools.filter((t) => t.edit).length;
  return (
    <div className={`orch-proc__tools${open ? ' is-open' : ''}${live ? ' is-live' : ''}`}>
      <button type="button" className="orch-proc__tool orch-proc__tools-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ToolIcon t={last} />
        <span className="orch-proc__tools-n">{zh ? `执行了 ${tools.length} 步` : `${tools.length} steps`}{edits ? (zh ? ` · 改了 ${edits} 处` : ` · ${edits} edits`) : ''}</span>
        {!open && <span key={tools.length} className="orch-proc__tools-last">{last.title}</span>}
        <svg className="orch-proc__tools-chev" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m4.5 2.5 3 3.5-3 3.5" /></svg>
      </button>
      {open && (
        <div className="orch-proc__tools-body">
          {tools.map((t, k) => <ToolRow key={k} t={t} cwd={cwd} />)}
        </div>
      )}
    </div>
  );
};

/** 「交给…」菜单: 同一任务里的其他进程 (主会话标「主」) */
const HandMenu: React.FC<{ anchor: DOMRect; zh: boolean; peers: ProcPeer[]; onPick: (p: ProcPeer) => void; onClose: () => void }> = ({ anchor, zh, peers, onPick, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    document.addEventListener('mousedown', down, true);
    return () => document.removeEventListener('mousedown', down, true);
  }, [onClose]);
  useMenuKeys(ref, onClose);
  const width = 220;
  const left = Math.min(window.innerWidth - width - 12, Math.max(12, anchor.left));
  const below = anchor.bottom + 6 + 44 * (peers.length + 1) < window.innerHeight;
  const style: React.CSSProperties = below ? { left, top: anchor.bottom + 6, width } : { left, bottom: window.innerHeight - anchor.top + 6, width };
  return (
    <div ref={ref} className="atl-model__menu orch-mm orch-procmenu" role="menu" style={style}>
      <div className="orch-mm__head">{zh ? '交给' : 'Hand off to'}</div>
      {peers.map((p) => (
        <button key={p.sessionId} type="button" className="orch-mm__row" onClick={() => onPick(p)}>
          {agentLogo(p.agent) && <img className="orch-procmenu__logo" src={agentLogo(p.agent)} alt="" draggable={false} />}
          <span className="orch-mm__label">{p.name}</span>
          {p.lead && <span className="orch-procmenu__tag">{zh ? '主' : 'Lead'}</span>}
        </button>
      ))}
    </div>
  );
};
