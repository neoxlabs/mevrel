
import { createAcpEventParser } from './acp/events.js';

export type ParsedEvent = {
  /** 给 timeline 的一行人话; 空串表示这条事件不值得展示 */
  line: string;
  /** 模型最终要看的正文 (助手回复), 会拼进结果 */
  text?: string;
  replacesText?: boolean;
  textDelta?: boolean;
  /** 观察到的工具调用名, 用于结尾摘要 */
  toolName?: string;
  /** 这条事件表示任务结束 */
  done?: boolean;
  /** 结束时的错误信息 */
  error?: string;
  /** 这个错误重试也没用 (额度 / 鉴权 / 未登录) —— runner 立刻停, 不陪它把几轮重连跑完 */
  fatal?: boolean;
  recovered?: boolean;
  step?: {
    phase: 'start' | 'end';
    id?: string;
    name: string;
    args?: Record<string, unknown>;
    targetPath?: string;
    success?: boolean;
    output?: string;
  };
  /** 这一轮的 token 用量 (非缓存输入 / 输出 / 缓存读) */
  usage?: { input: number; output: number; cacheRead: number };
  /** 对面自己的会话 id (Codex thread_id / Claude Code session_id) —— 接着干用 */
  resumeId?: string;
  /**
   * 这一轮**实际**请求的模型 (服务商 / 模型 id), 取自 CLI 自己报的请求事件 —— 记进账本做审计。
   * 声明的模型不可信: 本地代理 / 渠道可以把 opus 映射成别的 (11-27 调用桥报告), 以对面实际发出的为准。
   */
  model?: string;
};

export function isFatalAgentError(message: string): boolean {
  return /\b(401|402|403)\b|unauthori[sz]ed|forbidden|insufficient[_ ]?(quota|balance|credit)|quota|billing|额度|余额|欠费|not (logged|signed) in|please (log|sign) ?in|invalid[_ ]api[_ ]key|authentication/i.test(message);
}

export type StreamParser = {
  /** 喂一行, 返回 0..n 个事件 */
  feed(line: string): ParsedEvent[];
};

function safeJson(line: string): any | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(block => {
        if (typeof block === 'string') return block;
        if (block && typeof block === 'object') {
          const b = block as Record<string, any>;
          if (typeof b.text === 'string') return b.text;
        }
        return '';
      })
      .filter(Boolean)
      .join('');
  }
  return '';
}

/**
 * Claude Code `--output-format stream-json`
 *
 *   每行一个事件, `type` 取 system / assistant / user / result。
 *   assistant 的 message.content 是 Anthropic 的 block 数组 (text / tool_use)。
 */
/** Claude Code 的工具名 → 我们的 (成员卡片 / 账本按我们的名字认写文件、跑命令) */
const CLAUDE_TOOL_NAME: Record<string, string> = {
  Bash: 'execute_shell', Write: 'write_file', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit',
  Read: 'readfile', Glob: 'search', Grep: 'search', WebFetch: 'web_fetch', WebSearch: 'web_search',
};

/**
 * result 的用量 (A-16): 新版带 model_usage_since_last_result (这一轮全部请求, 含子 Agent / 小模型, 各模型相加) 就用它,
 *   否则 usage (只有主线程)。口径跟 Droid 一样按 Anthropic: input 不含缓存读, 缓存写算进 input; 缓存读单列。
 *   (账本那边 usageMeter 用同一个口径, 再把缓存读加回 input。)
 */
function claudeResultUsage(ev: any): { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number } {
  const mu = ev.model_usage_since_last_result;
  const rows = mu && typeof mu === 'object' && !Array.isArray(mu) ? Object.values(mu as Record<string, any>).filter((r) => r && typeof r === 'object') : [];
  if (!rows.length) return ev.usage ?? {};
  const sum = (k: string) => rows.reduce((a, r) => a + (typeof r[k] === 'number' && Number.isFinite(r[k]) ? r[k] : 0), 0);
  return { input_tokens: sum('inputTokens'), cache_creation_input_tokens: sum('cacheCreationInputTokens'), cache_read_input_tokens: sum('cacheReadInputTokens'), output_tokens: sum('outputTokens') };
}

function createClaudeStreamJsonParser(): StreamParser {
  const open = new Map<string, { name: string; args: Record<string, unknown>; targetPath?: string }>();
  return {
    feed(line) {
      const ev = safeJson(line);
      if (!ev || typeof ev !== 'object') {
        const t = line.trim();
        return t ? [{ line: t }] : [];
      }

      switch (ev.type) {
        case 'system':
          /* init 事件里有 session_id / cwd / 可用工具, 对用户没信息量 —— 只留会话 id 给「接着干」 */
          return typeof ev.session_id === 'string' ? [{ line: '', resumeId: ev.session_id }] : [];

        case 'assistant': {
          const out: ParsedEvent[] = [];
          const blocks = ev.message?.content;
          if (Array.isArray(blocks)) {
            for (const b of blocks) {
              if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
                out.push({ line: b.text.trim(), text: b.text });
              } else if (b?.type === 'tool_use' && typeof b.name === 'string') {
                const name = CLAUDE_TOOL_NAME[b.name] ?? b.name;
                const args = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>;
                const targetPath = typeof args.file_path === 'string' ? args.file_path : typeof args.path === 'string' ? args.path : undefined;
                if (typeof b.id === 'string') open.set(b.id, { name, args, targetPath });
                out.push({ line: `· ${b.name}`, toolName: b.name, step: { phase: 'start', id: b.id, name, args, targetPath } });
              }
            }
          }
          return out;
        }

        case 'user': {
          /* tool_result 回灌: 正文是给模型看的, 不往人话里放; 但结构化的一步要收尾 (成没成 / 输出尾巴) */
          const out: ParsedEvent[] = [];
          const blocks = ev.message?.content;
          if (Array.isArray(blocks)) {
            for (const c of blocks) {
              if (c?.type !== 'tool_result') continue;
              const o = open.get(String(c.tool_use_id));
              open.delete(String(c.tool_use_id));
              const body = Array.isArray(c.content) ? c.content.map((x: any) => x?.text ?? '').join('\n') : String(c.content ?? '');
              out.push({ line: '', step: { phase: 'end', id: c.tool_use_id, name: o?.name ?? 'tool', args: o?.args, targetPath: o?.targetPath, success: c.is_error !== true, output: body.slice(-4000) } });
            }
          }
          return out;
        }

        case 'result': {
          const isError = ev.is_error === true || ev.subtype === 'error_max_turns';
          const text = typeof ev.result === 'string' ? ev.result : '';
          const u = claudeResultUsage(ev);
          return [{
            line: isError ? `✗ ${ev.subtype ?? 'error'}` : '✓ 完成',
            text,
            /* result 复述的就是最后那条 assistant 消息, 追加会说两遍 */
            replacesText: Boolean(text),
            done: true,
            error: isError ? (text || String(ev.subtype ?? 'error')) : undefined,
            usage: { input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0 },
            ...(typeof ev.session_id === 'string' ? { resumeId: ev.session_id } : {}),
          }];
        }

        default:
          /* 解析成功但类型不认识 = 我们不关心的协议事件 (rate_limit_event 之类)。
           * 原样打出来只是给用户看一串 JSON —— 兜底展示只留给**没解析成功**的行。 */
          return [];
      }
    },
  };
}

/**
 * Codex `exec --json`
 *
 *   事件形状比 Claude 那边松, 而且换版本会变。所以这里按「能认出多少认多少」
 *   写: 先试几个已知字段位置, 都不中就把整行当文本。
 */
function createCodexJsonParser(): StreamParser {
  return {
    feed(line) {
      const ev = safeJson(line);
      if (!ev || typeof ev !== 'object') {
        const t = line.trim();
        return t ? [{ line: t }] : [];
      }

      /* 常见形态一: { type: 'item.completed', item: { type, text, ... } }
       * 常见形态二: { msg: { type: 'agent_message', message } }  (protocol 事件)
       * 两种都试, 顺序无所谓 —— 命中一个就够。 */
      if (ev.type === 'thread.started' && typeof ev.thread_id === 'string') {
        return [{ line: '', resumeId: ev.thread_id }];
      }
      const item = ev.item ?? ev.msg ?? ev;
      const kind = String(item?.type ?? ev.type ?? '');
      /* item.started / item.completed: 一步的开始和收尾 (成员卡片 / 账本要) */
      const phase: 'start' | 'end' | undefined = ev.type === 'item.started' ? 'start' : ev.type === 'item.completed' ? 'end' : undefined;

      if (/agent_message|assistant|message/.test(kind)) {
        const text = textOf(item.message ?? item.text ?? item.content);
        return text.trim() ? [{ line: text.trim(), text }] : [];
      }
      if (/reasoning|thinking/.test(kind)) {
        return [];
      }
      if (kind === 'file_change' && Array.isArray(item.changes)) {
        return (item.changes as Array<{ path?: string; kind?: string }>).map((c) => {
          const p = String(c.path ?? '');
          const name = c.kind === 'add' ? 'write_file' : c.kind === 'delete' ? 'delete_file' : 'edit';
          return {
            line: phase === 'end' ? `· ${c.kind === 'add' ? '写入' : c.kind === 'delete' ? '删除' : '修改'} ${p.split('/').pop()}` : '',
            toolName: 'apply_patch',
            ...(phase ? { step: { phase, id: `${item.id}:${p}`, name, args: { file_path: p }, targetPath: p, ...(phase === 'end' ? { success: item.status !== 'failed' } : {}) } } : {}),
          };
        });
      }
      if (/command|exec|shell/.test(kind)) {
        const raw = typeof item.command === 'string'
          ? item.command
          : Array.isArray(item.command) ? item.command.join(' ') : '';
        /* Codex 把命令包成 `/bin/zsh -lc '…'` —— 剥掉外壳, 看板 / 检查识别要的是里面那条 */
        const cmd = raw.replace(/^\/bin\/(?:ba|z)?sh -lc\s+/, '').replace(/^(['"])(.*)\1$/s, '$2');
        return [{
          line: phase === 'start' ? '' : (cmd ? `· $ ${cmd.slice(0, 160)}` : '· shell'),
          toolName: 'shell',
          ...(phase ? { step: {
            phase, id: item.id, name: 'execute_shell', args: { command: cmd },
            ...(phase === 'end' ? { success: item.exit_code === 0, output: String(item.aggregated_output ?? '').slice(-4000) } : {}),
          } } : {}),
        }];
      }
      if (/patch|apply/.test(kind)) {
        return [{ line: '· apply_patch', toolName: 'apply_patch' }];
      }
      if (ev.type === 'turn.completed' && ev.usage) {
        const u = ev.usage as { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
        /* 这一轮正常收尾: 路上顶层报过的「Reconnecting... 1/5」这种瞬时错误已经自己过去了, 不能把整次记成没做成 */
        return [{
          line: '✓ 完成', done: true, recovered: true,
          usage: { input: Math.max(0, (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0)), output: u.output_tokens ?? 0, cacheRead: u.cached_input_tokens ?? 0 },
        }];
      }
      if (/rate_limit|token_count|usage|heartbeat/.test(kind)) {
        return [];
      }
      if (kind === 'error' && /^item\./.test(String(ev.type ?? ''))) {
        const message = textOf(item.message ?? item.error) || 'warning';
        return isFatalAgentError(message)
          ? [{ line: `✗ ${message}`, error: message, fatal: true }]
          : [{ line: `⚠ ${message.slice(0, 200)}` }];
      }
      if (/error|failed/.test(kind)) {
        const errObj = item.error && typeof item.error === 'object' ? (item.error as { message?: unknown }).message : undefined;
        const message = textOf(item.message ?? errObj ?? item.error) || kind;
        const fatal = isFatalAgentError(message);
        /* 顶层「Reconnecting... 1/5」是它在重连, 不是结论: 先记下 (真连不上时这就是原因), 之后 turn.completed 会清掉 */
        if (!fatal && /^Reconnecting\.\.\./i.test(message)) return [{ line: `⚠ ${message.slice(0, 200)}`, error: message, fatal: false }];
        return [{ line: `✗ ${message}`, error: message, fatal, done: /turn|task|session/.test(kind) }];
      }
      if (/turn\.completed|task_complete|session\.completed|thread\.completed/.test(kind)) {
        return [{ line: '✓ 完成', done: true, recovered: true }];
      }

      /* 同上: 认得出是 JSON 但不认识类型的, 不往界面上倒 */
      return [];
    },
  };
}


/** 错误事件统一收口: 给人看的一行 + 给模型的原因 + 要不要立刻停 */
function errorEvent(message: string, done = true): ParsedEvent {
  return { line: `✗ ${message}`, error: message, fatal: isFatalAgentError(message), done };
}

/**
 * Factory Droid `droid exec -o stream-json`
 *
 *   system(init) / message(role user|assistant, text) / tool_call(toolName) / tool_result / completion(finalText)。
 *   completion.finalText 就是最后一条 assistant 消息 —— 跟 Claude 的 result 一样要替换不能追加。
 */
function createDroidStreamJsonParser(): StreamParser {
  let sawSpecificError = false;
  return {
    feed(line) {
      const ev = safeJson(line);
      if (!ev || typeof ev !== 'object') {
        const t = line.trim();
        return t ? [{ line: t }] : [];
      }
      switch (ev.type) {
        case 'message':
          if (ev.role === 'assistant' && typeof ev.text === 'string' && ev.text.trim()) {
            return [{ line: ev.text.trim(), text: `${ev.text}\n` }];
          }
          return [];
        case 'tool_call': {
          const name = String(ev.toolName ?? ev.toolId ?? 'tool');
          return [{ line: `· ${name}`, toolName: name }];
        }
        case 'completion': {
          const text = typeof ev.finalText === 'string' ? ev.finalText : '';
          /* A-22: 收尾一条带整轮合计 (Anthropic 口径: input 不含缓存读, 缓存写算进输入) */
          const u = ev.usage;
          const usage = u && typeof u === 'object' && (u.input_tokens || u.output_tokens || u.cache_read_input_tokens)
            ? { input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0 }
            : undefined;
          return [{ line: '✓ 完成', text, replacesText: Boolean(text), done: true, ...(usage ? { usage } : {}) }];
        }
        case 'error': {
          const message = textOf(ev.message ?? ev.error) || 'error';
          /* droid 先报真原因 (如 "405 Method Not Allowed"), 再补一句泛泛的 "Exec failed" ——
           * 后者只标记结束, 不能盖掉前者 */
          if (message === 'Exec failed' && sawSpecificError) return [{ line: '', done: true }];
          sawSpecificError = true;
          /* 没登录 Factory 又没配自定义模型 —— 光一句 "Authentication failed" 用户不知道下一步 */
          if (/Authentication failed/i.test(message)) {
            return [errorEvent(`${message} —— 在终端运行一次 \`droid\` 按提示登录；或在 ~/.factory/settings.json 的 customModels 里配自己的模型，Mevrel 会自动用它，不需要登录。`)];
          }
          return [errorEvent(message)];
        }
        default:
          return [];
      }
    },
  };
}

/**
 * OpenCode `opencode run --format json`
 *
 *   step_start / text(part.text) / tool_use(part.tool) / step_finish(part.reason) / error(error.data.message)。
 *   step_finish 每一步都会发, 只有 reason=stop 才是整轮结束 (tool-calls 表示还要接着跑)。
 */
/** OpenCode / Kimi Code 的工具名 → 我们的 (成员卡片 / 账本按我们的名字认写文件、跑命令) */
const OPENCODE_TOOL_NAME: Record<string, string> = {
  bash: 'execute_shell', write: 'write_file', edit: 'edit', patch: 'edit', multiedit: 'edit', read: 'readfile', glob: 'search', grep: 'search', list: 'search', webfetch: 'web_fetch',
};
const KIMI_TOOL_NAME: Record<string, string> = {
  Shell: 'execute_shell', Bash: 'execute_shell', Write: 'write_file', WriteFile: 'write_file', Edit: 'edit', StrReplaceFile: 'edit', Read: 'readfile', ReadFile: 'readfile', Glob: 'search', Grep: 'search', FetchURL: 'web_fetch', SearchWeb: 'web_search',
};
function pathArg(args: Record<string, unknown>): string | undefined {
  for (const k of ['filePath', 'file_path', 'path']) if (typeof args[k] === 'string') return args[k] as string;
  return undefined;
}

function createOpencodeJsonParser(): StreamParser {
  return {
    feed(line) {
      const ev = safeJson(line);
      if (!ev || typeof ev !== 'object') {
        const t = line.trim();
        return t ? [{ line: t }] : [];
      }
      const part = ev.part ?? {};
      const resume = typeof ev.sessionID === 'string' && ev.type === 'step_start' ? { resumeId: ev.sessionID } : {};
      switch (ev.type) {
        case 'step_start':
          return resume.resumeId ? [{ line: '', ...resume }] : [];
        case 'text':
          return typeof part.text === 'string' && part.text.trim()
            ? [{ line: part.text.trim(), text: `${part.text}\n` }]
            : [];
        case 'tool_use': {
          const raw = String(part.tool ?? 'tool');
          const name = OPENCODE_TOOL_NAME[raw] ?? raw;
          const st = part.state ?? {};
          const title = typeof st.title === 'string' ? st.title : '';
          const args = (st.input && typeof st.input === 'object' ? st.input : {}) as Record<string, unknown>;
          const targetPath = pathArg(args);
          const id = typeof part.callID === 'string' ? part.callID : undefined;
          /* run --format json 只在工具跑完才发这一条 (status completed / error): 一步的开始和结束一起给 */
          const out: ParsedEvent[] = [{ line: `· ${raw}${title ? ` ${title.slice(0, 120)}` : ''}`, toolName: raw, step: { phase: 'start', id, name, args, targetPath } }];
          if (st.status === 'completed' || st.status === 'error') {
            out.push({ line: '', step: { phase: 'end', id, name, args, targetPath, success: st.status === 'completed', output: String(st.output ?? st.error ?? '').slice(-4000) } });
          }
          return out;
        }
        case 'step_finish': {
          /* 每一步都带这一步自己的用量 (不是累计): input 不含缓存读, cache.read 单列 —— 逐步相加 (D68) */
          const t = part.tokens;
          const usage = t && typeof t === 'object' && (t.input || t.output || t.cache?.read)
            ? { input: (t.input ?? 0) + (t.cache?.write ?? 0), output: (t.output ?? 0) + (t.reasoning ?? 0), cacheRead: t.cache?.read ?? 0 }
            : undefined;
          const out: ParsedEvent[] = [];
          if (usage) out.push({ line: '', usage });
          if (part.reason === 'stop') out.push({ line: '✓ 完成', done: true });
          return out;
        }
        case 'error': {
          const err = ev.error ?? {};
          return [errorEvent(textOf(err.data?.message ?? err.message) || String(err.name ?? 'error'))];
        }
        default:
          return [];
      }
    },
  };
}

/**
 * Kimi Code `kimi -p … --output-format stream-json`
 *
 *   OpenAI 消息形状: {role:'assistant', content?, tool_calls?} / {role:'tool'} / {role:'meta'}。
 *   **没有结束事件** —— 以进程退出码为准; 失败时它往 stdout 打一行非 JSON 的 `error: …`。
 */
function createKimiStreamJsonParser(): StreamParser {
  let producedAnything = false;
  const open = new Map<string, { name: string; args: Record<string, unknown>; targetPath?: string }>();
  return {
    feed(line) {
      const ev = safeJson(line);
      if (!ev || typeof ev !== 'object') {
        const t = line.trim();
        if (/^error:/i.test(t)) return [errorEvent(t.replace(/^error:\s*/i, ''))];
        return t ? [{ line: t }] : [];
      }
      if (ev.role === 'meta' && ev.type === 'turn.step.retrying' && !producedAnything
        && /connection/i.test(String(ev.error_name ?? '')) && Number(ev.failed_attempt) >= 2) {
        return [{ ...errorEvent(`连不上它配置的模型接口（${ev.error_message ?? ev.error_name}）—— 检查 ~/.kimi-code/config.toml 里的 base_url 和 api_key`), fatal: true }];
      }
      if (ev.role === 'meta' && ev.type === 'session.resume_hint' && typeof ev.session_id === 'string') {
        return [{ line: '', resumeId: ev.session_id }];
      }
      if (ev.role === 'tool') {
        const id = String(ev.tool_call_id ?? '');
        const o = open.get(id);
        open.delete(id);
        const body = textOf(ev.content);
        return [{ line: '', step: { phase: 'end', id, name: o?.name ?? 'tool', args: o?.args, targetPath: o?.targetPath, success: !/^(error|failed)\b/i.test(body.trim()), output: body.slice(-4000) } }];
      }
      if (ev.role !== 'assistant') return [];
      producedAnything = true;
      const out: ParsedEvent[] = [];
      const content = textOf(ev.content);
      if (content.trim()) out.push({ line: content.trim(), text: `${content}\n` });
      if (Array.isArray(ev.tool_calls)) {
        for (const call of ev.tool_calls) {
          const raw = String(call?.function?.name ?? 'tool');
          const name = KIMI_TOOL_NAME[raw] ?? raw;
          let args: Record<string, unknown> = {};
          try { const a = JSON.parse(String(call?.function?.arguments ?? '{}')); if (a && typeof a === 'object') args = a; } catch { /* 参数不是 JSON */ }
          const targetPath = pathArg(args);
          const id = typeof call?.id === 'string' ? call.id : undefined;
          if (id) open.set(id, { name, args, targetPath });
          out.push({ line: `· ${raw}`, toolName: raw, step: { phase: 'start', id, name, args, targetPath } });
        }
      }
      return out;
    },
  };
}

function createClineJsonParser(): StreamParser {
  return {
    feed(line) {
      const ev = safeJson(line);
      if (!ev || typeof ev !== 'object') {
        const t = line.trim();
        return t ? [{ line: t }] : [];
      }
      if (ev.type !== 'agent_event' || !ev.event) return [];
      const e = ev.event;
      if (e.type === 'content_end' && e.contentType === 'text' && typeof e.text === 'string' && e.text.trim()) {
        return [{ line: e.text.trim(), text: `${e.text}\n` }];
      }
      if (e.type === 'content_start' && e.contentType === 'tool') {
        const name = String(e.toolName ?? 'tool');
        return [{ line: `· ${name}`, toolName: name }];
      }
      /* A-22: 每次请求一条用量 (不是累计); inputTokens 含缓存读 (6191 里有 5632 读缓存), 减掉才是新输入 */
      if (e.type === 'usage' && (e.inputTokens || e.outputTokens)) {
        const cacheRead = Number(e.cacheReadTokens ?? 0);
        return [{ line: '', usage: { input: Math.max(0, Number(e.inputTokens ?? 0) - cacheRead) + Number(e.cacheWriteTokens ?? 0), output: Number(e.outputTokens ?? 0), cacheRead } }];
      }
      if (e.type === 'done') {
        const text = typeof e.text === 'string' ? e.text : '';
        if (e.reason === 'error') return [errorEvent(text || 'error')];
        return [{ line: '✓ 完成', text, replacesText: Boolean(text), done: true }];
      }
      return [];
    },
  };
}

const PI_TOOL_NAME: Record<string, string> = {
  bash: 'execute_shell', write: 'write_file', edit: 'edit', read: 'readfile', grep: 'search', find: 'search', ls: 'search',
};

/** "401: {\"message\":\"…\"}" → 里面那句 message; 认不出就原样 */
function piErrorText(raw: string): string {
  const m = /^(\d{3}):\s*(\{[\s\S]*\})\s*$/.exec(raw.trim());
  if (m) {
    try {
      const j = JSON.parse(m[2]);
      const msg = j?.error?.message ?? j?.message;
      if (typeof msg === 'string' && msg.trim()) return `${m[1]} ${msg.trim()}`;
    } catch { /* 不是 JSON */ }
  }
  return raw.trim();
}

export function piArgs(raw: string, args: Record<string, unknown>): Record<string, unknown> {
  const p = typeof args.path === 'string' ? args.path : undefined;
  if (raw === 'edit' && Array.isArray(args.edits)) {
    const edits = (args.edits as Array<Record<string, unknown>>).filter((e) => e && typeof e === 'object');
    const hunks = edits.map((e) => ({ old_string: String(e.oldText ?? e.old_string ?? ''), new_string: String(e.newText ?? e.new_string ?? '') }));
    return { ...args, ...(p ? { file_path: p } : {}), ...(hunks[0] ?? {}), ...(hunks.length > 1 ? { hunks } : {}) };
  }
  if (raw === 'write' && p) return { ...args, file_path: p };
  return args;
}

function createPiJsonParser(): StreamParser {
  let failed: string | undefined;
  /* tool_execution_end 不一定带 args —— 用 start 时记下的, 否则写过的文件进不了看板 */
  const startArgs = new Map<string, Record<string, unknown>>();
  return {
    feed(line) {
      const ev = safeJson(line);
      if (!ev || typeof ev !== 'object') {
        const t = line.trim();
        return t ? [{ line: t }] : [];
      }
      switch (ev.type) {
        case 'session':
          return typeof ev.id === 'string' ? [{ line: '', resumeId: ev.id }] : [];
        case 'message_end': {
          const msg = ev.message ?? {};
          if (msg.role !== 'assistant') return [];
          const out: ParsedEvent[] = [];
          const u = msg.usage;
          if (u && (u.input || u.output || u.cacheRead)) out.push({ line: '', usage: { input: u.input ?? 0, output: u.output ?? 0, cacheRead: u.cacheRead ?? 0 } });
          if (msg.stopReason === 'error' || msg.stopReason === 'aborted') {
            if (msg.stopReason === 'error') {
              failed = piErrorText(String(msg.errorMessage ?? 'error'));
              out.push(errorEvent(failed, false));
            }
            return out;
          }
          if (failed) { failed = undefined; out.push({ line: '', recovered: true }); }
          const text = Array.isArray(msg.content)
            ? msg.content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('')
            : '';
          if (text.trim()) out.push({ line: text.trim(), text: `${text}\n` });
          return out;
        }
        case 'tool_execution_start': {
          const raw = String(ev.toolName ?? 'tool');
          const name = PI_TOOL_NAME[raw] ?? raw;
          const args = piArgs(raw, (ev.args && typeof ev.args === 'object' ? ev.args : {}) as Record<string, unknown>);
          const targetPath = typeof args.path === 'string' ? args.path : typeof args.file_path === 'string' ? args.file_path : undefined;
          if (typeof ev.toolCallId === 'string') startArgs.set(ev.toolCallId, args);
          return [{ line: `· ${raw}`, toolName: raw, step: { phase: 'start', id: ev.toolCallId, name, args, targetPath } }];
        }
        case 'tool_execution_end': {
          const raw = String(ev.toolName ?? 'tool');
          const name = PI_TOOL_NAME[raw] ?? raw;
          const args = (ev.args && typeof ev.args === 'object' ? piArgs(raw, ev.args) : startArgs.get(ev.toolCallId)) as Record<string, unknown> | undefined;
          startArgs.delete(ev.toolCallId);
          const body = textOf(ev.result?.content);
          const p = args?.path ?? args?.file_path;
          return [{ line: '', step: { phase: 'end', id: ev.toolCallId, name, args, targetPath: typeof p === 'string' ? p : undefined, success: ev.isError !== true, output: body.slice(-4000) } }];
        }
        case 'auto_retry_end':
          if (ev.success === false && typeof ev.finalError === 'string') {
            failed = piErrorText(ev.finalError);
            return [errorEvent(failed, false)];
          }
          return [];
        case 'agent_settled':
          if (ev.aborted) return [{ line: '', done: true, error: '已停止' }];
          return failed ? [{ line: '', done: true, error: failed }] : [{ line: '✓ 完成', done: true }];
        default:
          return [];
      }
    },
  };
}

const AGY_TOOL_NAME: Record<string, string> = {
  run_command: 'execute_shell', run_shell_command: 'execute_shell', shell: 'execute_shell', bash: 'execute_shell',
  write_to_file: 'write_file', write_file: 'write_file', create_file: 'write_file',
  replace_file_content: 'edit', edit_file: 'edit', replace: 'edit', multi_replace_file_content: 'edit',
  view_file: 'readfile', read_file: 'readfile', read_many_files: 'readfile',
  grep_search: 'search', find_by_name: 'search', list_dir: 'search', glob: 'search', search_file_content: 'search',
};

function agyErrorText(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object') {
    const o = e as Record<string, unknown>;
    const m = o.message ?? o.short_error ?? o.reason ?? o.status;
    if (typeof m === 'string' && m) return m;
  }
  return 'error';
}

function agyNum(...vs: unknown[]): number {
  for (const v of vs) if (typeof v === 'number' && Number.isFinite(v)) return v;
  return 0;
}
function agyState(raw: unknown): 'start' | 'end' | null {
  const s = String(raw ?? '').toUpperCase();
  if (/^(ACTIVE|RUNNING|IN_PROGRESS|STARTED|PENDING)$/.test(s)) return 'start';
  if (/^(DONE|COMPLETED|COMPLETE|SUCCESS|SUCCEEDED|ERROR|FAILED|CANCELED|CANCELLED)$/.test(s)) return 'end';
  return null;
}
function agyArgs(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const p = { ...(raw as Record<string, unknown>) };
  /* 我们的卡片认 command / file_path —— 把 agy 的写法补成这两个, 原字段保留 */
  const cmd = p.command ?? p.CommandLine ?? p.commandLine ?? p.cmd;
  if (typeof cmd === 'string' && p.command === undefined) p.command = cmd;
  /* 1.5.17 实录: read_file / edit_file 的参数是 { Path } (大写 P) */
  const fp = p.file_path ?? p.path ?? p.Path ?? p.TargetFile ?? p.AbsolutePath ?? p.targetFile ?? p.absolutePath;
  if (typeof fp === 'string' && p.file_path === undefined) p.file_path = fp;
  return p;
}

function createAgyStreamJsonParser(): StreamParser {
  /* step_index → 开始时的参数 (DONE 那条不一定再带 parameters) */
  const startArgs = new Map<string, Record<string, unknown>>();
  let sawDelta = false;
  return {
    feed(line) {
      const t = line.trim();
      if (t.startsWith('AGY_ERROR:')) {
        const j = safeJson(t.slice('AGY_ERROR:'.length));
        return [errorEvent(agyErrorText(j ?? t.slice(10).trim()))];
      }
      const ev = safeJson(line);
      if (!ev || typeof ev !== 'object') return t ? [{ line: t }] : [];
      switch (String(ev.event ?? ev.type ?? '').toLowerCase()) {
        case 'init': {
          const model = ev.init?.model ?? ev.model;
          const out: ParsedEvent[] = [];
          const cid = ev.conversation_id ?? ev.init?.conversation_id ?? ev.conversationId;
          if (typeof cid === 'string') out.push({ line: '', resumeId: cid });
          if (typeof model === 'string' && model) out.push({ line: `· ${model}` });
          return out;
        }
        case 'step':
        case 'step_update': {
          const s = ev.step_update ?? ev.step ?? ev;
          const idx = String(s.step_index ?? s.stepIndex ?? s.id ?? -1);
          const stepType = String(s.step_type ?? s.stepType ?? '').toLowerCase();
          const delta = s.text_delta ?? s.delta ?? (stepType === 'agent_response' ? s.text : undefined);
          if (stepType === 'agent_response' && typeof delta === 'string' && delta) {
            sawDelta = true;
            return [{ line: '', text: delta, textDelta: true }];
          }
          if (stepType !== 'tool') return [];
          const info = s.tool_info ?? s.toolInfo ?? s.tool ?? {};
          const raw = String(s.tool_name ?? s.toolName ?? info.name ?? 'tool');
          const name = AGY_TOOL_NAME[raw] ?? raw;
          const params = agyArgs(info.parameters ?? info.params ?? info.args ?? info.input) ?? startArgs.get(idx);
          const p = params?.file_path;
          const targetPath = typeof p === 'string' ? p : undefined;
          const phase = agyState(s.state ?? s.status);
          if (phase === 'start') {
            if (params) startArgs.set(idx, params);
            return [{ line: `· ${raw}`, toolName: raw, step: { phase: 'start', id: idx, name, args: params, targetPath } }];
          }
          if (phase === 'end') {
            startArgs.delete(idx);
            const errRaw = info.error ?? s.error;
            const err = errRaw ? agyErrorText(errRaw) : (/^(ERROR|FAILED)$/i.test(String(s.state ?? s.status ?? '')) ? 'failed' : undefined);
            const output = typeof info.output === 'string' ? info.output : textOf(info.output ?? info.result);
            return [{ line: err ? `✗ ${raw}: ${err}` : '', step: { phase: 'end', id: idx, name, args: params, targetPath, success: !err, output: (err ?? output).slice(-4000) } }];
          }
          return [];
        }
        case 'result': {
          const r = ev.result && typeof ev.result === 'object' ? ev.result : ev;
          const out: ParsedEvent[] = [];
          const u = r.usage ?? r.usageMetadata;
          if (u && typeof u === 'object') {
            const input = agyNum(u.input_tokens, u.inputTokens, u.prompt_tokens, u.promptTokenCount);
            const cached = agyNum(u.cache_read_tokens, u.cacheReadTokens, u.cached_tokens, u.cachedContentTokenCount);
            const output = agyNum(u.output_tokens, u.outputTokens, u.candidates_tokens, u.candidatesTokenCount);
            const thinking = agyNum(u.thinking_tokens, u.thinkingTokens, u.thoughts_tokens, u.thoughtsTokenCount);
            const total = agyNum(u.total_tokens, u.totalTokens, u.totalTokenCount);
            /* Gemini API 的写法 (promptTokenCount / cachedContentTokenCount) 是含缓存的, 照旧减 */
            const geminiStyle = typeof u.promptTokenCount === 'number' && typeof u.input_tokens !== 'number' && typeof u.inputTokens !== 'number';
            const inputIncludesCache = geminiStyle || (cached > 0 && input >= cached && total > 0 && Math.abs(total - (input + output)) > Math.abs(total - (input - cached + output)));
            const fresh = inputIncludesCache ? input - cached : input;
            if (input || output || cached) out.push({ line: '', usage: { input: Math.max(0, fresh), output: output + thinking, cacheRead: cached } });
          }
          const status = String(r.status ?? 'SUCCESS').toUpperCase();
          if (status === 'SUCCESS' || status === 'SUCCEEDED' || status === 'OK') {
            const resp = r.response ?? r.text ?? r.output;
            const text = typeof resp === 'string' ? resp : textOf(resp);
            if (text.trim()) out.push({ line: sawDelta ? '' : text.trim(), text: `${text}\n`, replacesText: true });
            out.push({ line: '', done: true });
            return out;
          }
          if (status === 'CANCELED' || status === 'CANCELLED' || status === 'INTERRUPTED') { out.push({ line: '', done: true, error: '已停止' }); return out; }
          out.push(errorEvent(r.error ? agyErrorText(r.error) : status));
          return out;
        }
        default:
          return [];
      }
    },
  };
}

const ZCODE_TOOL_NAME: Record<string, string> = {
  Bash: 'execute_shell', bash: 'execute_shell', shell: 'execute_shell',
  Write: 'write_file', write: 'write_file', write_file: 'write_file',
  Edit: 'edit', edit: 'edit', MultiEdit: 'edit', apply_patch: 'edit',
  Read: 'readfile', read: 'readfile', read_file: 'readfile',
  Grep: 'search', Glob: 'search', LS: 'search', grep: 'search', glob: 'search',
};

function createZcodeStreamJsonParser(): StreamParser {
  const toolNames = new Map<string, string>();
  const toolArgs = new Map<string, Record<string, unknown>>();
  let sawDelta = false;
  let sessionSent = false;
  let lastModel = '';
  return {
    feed(line) {
      const t = line.trim();
      const ev = safeJson(line);
      if (!ev || typeof ev !== 'object') return t ? [{ line: t }] : [];
      const out: ParsedEvent[] = [];
      const sid = ev.sessionId ?? ev.session_id;
      if (!sessionSent && typeof sid === 'string' && sid.startsWith('sess_')) { sessionSent = true; out.push({ line: '', resumeId: sid }); }
      const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
      switch (String(ev.type ?? '')) {
        case 'model.streaming': {
          if (p.kind === 'text_delta' && typeof p.delta === 'string' && p.delta) {
            sawDelta = true;
            out.push({ line: '', text: p.delta, textDelta: true });
          }
          return out;
        }
        case 'session.updated': {
          const modelId = typeof p.modelId === 'string' ? p.modelId : '';
          if (modelId) {
            const model = typeof p.providerId === 'string' && p.providerId ? `${p.providerId}/${modelId}` : modelId;
            if (model !== lastModel) { lastModel = model; out.push({ line: `· ${modelId}`, model }); }
          }
          return out;
        }
        case 'tool.updated': {
          const id = String(p.toolCallId ?? p.callId ?? p.id ?? '');
          const raw = String(p.toolName ?? p.name ?? toolNames.get(id) ?? 'tool');
          const name = ZCODE_TOOL_NAME[raw] ?? raw;
          const rawArgs = p.input ?? p.args ?? p.arguments ?? p.parameters;
          const args = agyArgs(rawArgs) ?? toolArgs.get(id);
          const fp = args?.file_path;
          const targetPath = typeof fp === 'string' ? fp : undefined;
          if (p.kind === 'started') {
            if (id) { toolNames.set(id, raw); if (args) toolArgs.set(id, args); }
            out.push({ line: `· ${raw}`, toolName: raw, step: { phase: 'start', id, name, args, targetPath } });
          } else if (p.kind === 'result' || p.kind === 'error') {
            toolNames.delete(id); toolArgs.delete(id);
            const errRaw = p.kind === 'error' ? (p.error ?? p.message ?? 'failed') : undefined;
            const err = errRaw === undefined ? undefined : agyErrorText(errRaw);
            const res = p.result ?? p.output ?? p.content;
            const output = typeof res === 'string' ? res : textOf(res);
            out.push({ line: err ? `✗ ${raw}: ${err}` : '', step: { phase: 'end', id, name, args, targetPath, success: !err, output: (err ?? output).slice(-4000) } });
          }
          return out;
        }
        case 'turn.failed': {
          const e = p.error ?? p;
          out.push(errorEvent(agyErrorText(e)));
          return out;
        }
        case 'result': {
          const u = ev.usage;
          if (u && typeof u === 'object') {
            const cached = agyNum(u.cacheReadTokens, u.cache_read_tokens);
            const input = agyNum(u.inputTokens, u.input_tokens);
            const output = agyNum(u.outputTokens, u.output_tokens) + agyNum(u.reasoningTokens, u.reasoning_tokens);
            if (input || output || cached) out.push({ line: '', usage: { input, output, cacheRead: cached } });
          }
          const resp = typeof ev.response === 'string' ? ev.response : textOf(ev.response);
          if (resp.trim()) out.push({ line: sawDelta ? '' : resp.trim(), text: `${resp}\n`, replacesText: true });
          const status = String(ev.projection?.status ?? '').toLowerCase();
          if (/error|fail/.test(status)) out.push(errorEvent(status));
          else out.push({ line: '', done: true });
          return out;
        }
        default:
          return out;
      }
    },
  };
}

function createTextParser(): StreamParser {
  return {
    feed(line) {
      const t = line.replace(/\s+$/, '');
      return t.trim() ? [{ line: t, text: `${t}\n` }] : [];
    },
  };
}

export function createStreamParser(format: string): StreamParser {
  switch (format) {
    case 'claude-stream-json': return createClaudeStreamJsonParser();
    case 'codex-json': return createCodexJsonParser();
    case 'droid-stream-json': return createDroidStreamJsonParser();
    case 'opencode-json': return createOpencodeJsonParser();
    case 'kimi-stream-json': return createKimiStreamJsonParser();
    case 'cline-json': return createClineJsonParser();
    case 'pi-json': return createPiJsonParser();
    case 'agy-stream-json': return createAgyStreamJsonParser();
    case 'zcode-stream-json': return createZcodeStreamJsonParser();
    /* ACP 只看不答的那一半 (账本按原始行算用量用它); 派活时 runner 用的是 acp/session.ts */
    case 'acp': return createAcpEventParser();
    default: return createTextParser();
  }
}
