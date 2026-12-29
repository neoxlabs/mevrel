import type { WorkRaw } from './types';
import { stripToolHintHeader } from './toolResultHint';
import { unwrapContextualOutput } from './unwrapToolOutput';
import { plainChange, plainChangeFromOutput } from './workPlainPresentation';

export type WorkMark = 'ok' | 'warn' | 'bad';

export interface WorkDetailItem {
  title: string;
  /** 标题下一行的小字 (网址域名 / 出处) */
  sub?: string;
  /** 点开这一条才看的正文 (网页摘要等) */
  body?: string;
  url?: string;
  /** 看网页: 画成带预览图 / 站点图标的链接卡 (主进程抓 og 信息), 不是一行字 */
  card?: boolean;
  mark?: WorkMark;
  before?: string;
  after?: string;
}

export interface WorkDetail {
  /** 输入: 人话 key + 值 */
  ask: Array<{ k: string; v: string }>;
  /** 涉及的文件 (可点 → 右侧打开) */
  files: Array<{ path: string; label?: string }>;
  counts: Array<{ label: string; mark?: WorkMark }>;
  /** 一句结论 (核对文书的总评 / 没找到) */
  note?: string;
  items: WorkDetailItem[];
  /** items 之外没列出的条数 */
  more?: number;
  /** 结果纯文本 (已截断) 和全文 (比截断的长时才有, 用于「展开全部」) */
  text?: string;
  textFull?: string;
  failed?: boolean;
  /** 还在跑 (没有结果) */
  pending?: boolean;
}

const ITEM_MAX = 5;
const TEXT_LINES = 6;
const TEXT_CHARS = 360;
const FULL_CHARS = 6000;
const ASK_MAX = 4;

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, ' ').trim();
const isPathLike = (v: string): boolean => /^(\/|~\/|[A-Za-z]:[\\/])/.test(v) && /\.[A-Za-z0-9]{1,6}$/.test(v) && !/\n/.test(v);
const baseName = (p: string): string => p.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? p;

function readOutput(output: string | undefined): { text: string; json?: Record<string, any>; meta?: Record<string, any> } {
  if (!output) return { text: '' };
  const un = unwrapContextualOutput(output);
  const text = un ? (un.content ?? un.summary ?? '') : stripToolHintHeader(output.trim());
  let json: Record<string, any> | undefined;
  const t = text.trim();
  if (t.startsWith('{')) {
    try { const p = JSON.parse(t); if (p && typeof p === 'object' && !Array.isArray(p)) json = p; } catch { /* 不是 JSON */ }
  }
  return { text, json, meta: un?.metadata as Record<string, any> | undefined };
}

/** 纯文本预览: 前几行, 太长的截断, 全文留给「展开全部」 */
/** 给人读的纯文本: 去掉读文件工具的头 (文件 / 总行数 / 策略) 和行号, 去掉 markdown 记号 */
export function plainText(text: string): string {
  let s = text.replace(/\r/g, '');
  /* 读文件工具: 「--- 内容（带行号，便于阅读）---」之后才是正文 */
  const body = /^-{3}\s*(内容|content)[^\n]*-{3}\s*$/im.exec(s);
  if (body) s = s.slice(body.index + body[0].length);
  const lines = s.split('\n');
  const numbered = lines.filter((l) => /^\s*\d+\s*[|│→]\s?/.test(l)).length;
  if (numbered >= Math.max(2, lines.filter((l) => l.trim()).length * 0.6)) {
    s = lines.map((l) => l.replace(/^\s*\d+\s*[|│→]\s?/, '')).join('\n');
  }
  return s
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*]\s+/gm, '· ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function preview(d: WorkDetail, text: string): void {
  const s = plainText(text);
  if (!s) return;
  const lines = s.split('\n');
  let head = lines.slice(0, TEXT_LINES).join('\n');
  if (head.length > TEXT_CHARS) head = `${head.slice(0, TEXT_CHARS - 1)}…`;
  d.text = head;
  if (head.length < s.length) d.textFull = s.length > FULL_CHARS ? `${s.slice(0, FULL_CHARS - 1)}…` : s;
}

/* ── 入参 key 的人话 ─────────────────────────────────────────── */
const KEY_ZH: Record<string, string> = {
  query: '关键词', q: '关键词', keywords: '关键词', pattern: '找', kind: '范围', id: '编号',
  url: '网址', title: '标题', name: '名称', text: '内容', content: '内容', limit: '条数', path: '文件', file_path: '文件',
  save_path: '存到', output_path: '存到', source: '文件', question: '问题', topic: '主题', city: '城市', location: '地点',
  description: '说明', prompt: '描述', language: '语言', sheet: '工作表', range: '范围', find: '找', replace: '换成',
  new_text: '新内容', index: '第几段', example: '带实例', recording: '录音', audio_path: '录音',
};
const KEY_EN: Record<string, string> = { query: 'Query', q: 'Query', url: 'URL', path: 'File', file_path: 'File', title: 'Title', text: 'Text' };
/* 不给人看的入参: 内部开关 / 很长的正文 (正文在结果或文件里看) */
const ASK_SKIP = /^(overwrite|toc|preset|header|author|timeout|max_?\w*|async|background|run_in_background|description_only|cwd|env|encoding|edits|cells|data|rows|slots|content|messages|schema)$/i;

function humanKey(k: string, zh: boolean): string {
  const t = (zh ? KEY_ZH : KEY_EN)[k];
  if (t) return t;
  return k.replace(/_/g, ' ');
}

function askFromArgs(d: WorkDetail, args: Record<string, unknown> | undefined, zh: boolean, skip: string[] = []): void {
  if (!args) return;
  for (const [k, v] of Object.entries(args)) {
    if (skip.includes(k) || ASK_SKIP.test(k)) continue;
    const val = Array.isArray(v) ? v.map(str).filter(Boolean).join(zh ? '、' : ', ') : str(v);
    if (!val) continue;
    if (isPathLike(val)) { addFile(d, val); continue; }
    if (d.ask.length >= ASK_MAX) continue;
    if (typeof v === 'boolean') { if (v) d.ask.push({ k: humanKey(k, zh), v: zh ? '是' : 'yes' }); continue; }
    d.ask.push({ k: humanKey(k, zh), v: clip(oneLine(val), 120) });
  }
}

function addFile(d: WorkDetail, path: string, label?: string): void {
  const p = path.trim();
  if (!p || d.files.some((f) => f.path === p)) return;
  d.files.push(label ? { path: p, label } : { path: p });
}

function pathArg(args: Record<string, unknown> | undefined): string {
  if (!args) return '';
  return str(args.file_path) || str(args.path) || str(args.save_path) || str(args.source) || str(args.file) || str(args.output_path);
}

/* ── 按块拆 (空行分段) ──────────────────────────────────────────── */
const blocks = (text: string): string[] => text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);

function capItems(d: WorkDetail, items: WorkDetailItem[]): void {
  d.items = items.slice(0, ITEM_MAX);
  if (items.length > ITEM_MAX) d.more = items.length - ITEM_MAX;
}

/* (专业检索 / 文书核对 / 原件填表 / 证据识别几类工具 11-25 随所属模式下线, 详情呈现一并删掉) */

/* ── 录音转写 (transcribe_recording) ─────────────────────────────── */
function transcribe(d: WorkDetail, raw: WorkRaw, text: string, zh: boolean): void {
  const rec = pathArg(raw.args) || str(raw.args?.audio_path);
  const saved = /文字稿已存[:：]\s*(.+)$/m.exec(text)?.[1]?.trim();
  if (saved) addFile(d, saved, zh ? '文字稿' : 'Transcript');
  if (rec) addFile(d, rec, zh ? '录音' : 'Recording');
  const stat = /^时长\s*(\S+)\s*·\s*(\d+\s*位说话人|分段说话人编号，身份待核对)\s*·\s*(\d+)\s*句/m.exec(text);
  if (stat) {
    d.counts.push(
      { label: zh ? `时长 ${stat[1]}` : `${stat[1]} long` },
      { label: zh ? stat[2]! : /^\d+/.test(stat[2]!) ? `${parseInt(stat[2]!, 10)} speakers` : 'Speaker identities need review', ...(/待核对/.test(stat[2]!) ? { mark: 'warn' as const } : {}) },
      { label: zh ? `${stat[3]} 句` : `${stat[3]} lines` },
    );
    const body = text.slice(text.indexOf(stat[0]) + stat[0].length).replace(/^.*$/m, '').replace(/^\s*#.*$/gm, '').replace(/^\s*(时长|录音|文件)[:：\s].*$/gm, '').trim();
    preview(d, body);
  } else if (text) d.note = oneLine(text.split('\n')[0]!);
}

/* ── 联网 ──────────────────────────────────────────────────────── */
function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}
function webSearch(d: WorkDetail, raw: WorkRaw, out: ReturnType<typeof readOutput>, zh: boolean): void {
  const q = str(raw.args?.query) || str(raw.args?.q);
  if (q) d.ask.push({ k: zh ? '搜索' : 'Search', v: q });
  const results = (out.meta?.results ?? out.json?.results) as Array<{ title?: string; url?: string; description?: string; snippet?: string }> | undefined;
  if (Array.isArray(results) && results.length) {
    capItems(d, results.map((r) => ({
      title: str(r.title) || hostOf(str(r.url)) || str(r.url),
      sub: hostOf(str(r.url)) || undefined,
      url: str(r.url) || undefined,
      body: str(r.description) || str(r.snippet) || undefined,
    })));
    d.counts.push({ label: zh ? `${results.length} 条结果` : `${results.length} results` });
    return;
  }
  const items: WorkDetailItem[] = [];
  for (const b of blocks(out.text)) {
    const url = /https?:\/\/[^\s)\]"']+/.exec(b)?.[0];
    if (!url) continue;
    const lines = b.split('\n').map((l) => l.trim()).filter((l) => l && !l.includes(url));
    const title = (lines[0] ?? '').replace(/^(\[\]\s*)?\d+\.\s*/, '').replace(/^[*#\s]+|\*+$/g, '');
    items.push({ title: title || hostOf(url) || url, sub: hostOf(url) || undefined, url, body: lines.slice(1).join(' ') || undefined });
  }
  if (items.length) capItems(d, items);
  else preview(d, out.text);
}

function webFetch(d: WorkDetail, raw: WorkRaw, out: ReturnType<typeof readOutput>, zh: boolean): void {
  const url = str(raw.args?.url);
  const meta = out.meta ?? {};
  if (url) d.items = [{ title: str(meta.page_title), sub: hostOf(url) || undefined, url, card: true }];
  if (typeof meta.content_chars === 'number') d.counts.push({ label: zh ? `正文 ${meta.content_chars} 字` : `${meta.content_chars} chars` });
  if (!out.json) preview(d, out.text);
}

/* ── 文档 / 表格 / 文件 ───────────────────────────────────────── */
function changeItems(d: WorkDetail, raw: WorkRaw, zh: boolean): void {
  const c = plainChangeFromOutput(raw.tool, raw.output, zh) ?? plainChange(raw.tool, raw.args, zh);
  if (c?.type !== 'change') return;
  d.items = c.items.map((it) => ({ title: it.label ?? '', before: it.before, after: it.after }));
  if (c.more) d.more = c.more;
}

function office(d: WorkDetail, raw: WorkRaw, out: ReturnType<typeof readOutput>, zh: boolean): boolean {
  const t = raw.tool;
  if (!/^(word_|sheet_|deck_|pptx_)/.test(t) && t !== 'create_slides' && t !== 'read_document' && t !== 'open_surface' && t !== 'update_surface') return false;
  const j = out.json ?? {};
  const made = str(j.file_path) || str(j.path) || str(j.output_path);
  const src = pathArg(raw.args);
  if (made) addFile(d, made, t === 'word_redline' ? (zh ? '修订稿' : 'Redline') : undefined);
  if (str(j.clean_copy_path)) addFile(d, str(j.clean_copy_path), zh ? '清洁稿' : 'Clean copy');
  if (src) addFile(d, src, made && made !== src ? (zh ? '原稿' : 'Original') : undefined);
  if (t === 'word_redline') {
    if (typeof j.applied === 'number') d.counts.push({ label: zh ? `改了 ${j.applied} 处` : `${j.applied} edits`, mark: 'ok' });
    const cm = j.verify?.comments;
    if (typeof cm === 'number' && cm > 0) d.counts.push({ label: zh ? `批注 ${cm} 条` : `${cm} comments` });
    const miss = Array.isArray(j.not_applied) ? j.not_applied.length : 0;
    if (miss) d.counts.push({ label: zh ? `${miss} 处没改成` : `${miss} not applied`, mark: 'warn' });
  }
  if (t === 'word_create') {
    if (typeof j.paragraphs === 'number') d.counts.push({ label: zh ? `${j.paragraphs} 段` : `${j.paragraphs} paragraphs` });
    if (typeof j.tables === 'number' && j.tables) d.counts.push({ label: zh ? `${j.tables} 个表格` : `${j.tables} tables` });
  }
  changeItems(d, raw, zh);
  /* 读文档 / 看段落: 给前几行正文 (纯文本才给, JSON 不摊) */
  if (!d.items.length && !out.json && /^(read_document|word_get|word_describe|pptx_read|sheet_get|sheet_describe)/.test(t)) preview(d, out.text);
  if (str(raw.args?.title) && (t === 'open_surface' || t === 'deck_begin')) d.ask.push({ k: humanKey('title', zh), v: str(raw.args?.title) });
  return true;
}

/** JSON 结果的兜底: 顶层的短字段说成 key: value, 不摊整段 */
function jsonFacts(d: WorkDetail, j: Record<string, any>, zh: boolean): void {
  if (typeof j.error === 'string') { d.note = clip(oneLine(j.error), 160); return; }
  const facts: string[] = [];
  for (const [k, v] of Object.entries(j)) {
    if (/^(ok|next|hint|type|status|tool)$/.test(k)) continue;
    const s = str(v);
    if (!s) continue;
    if (isPathLike(s)) { addFile(d, s); continue; }
    if (s.length <= 60 && facts.length < ASK_MAX) facts.push(`${humanKey(k, zh)}: ${s}`);
  }
  if (facts.length) d.text = facts.join('\n');
}

/**
 * 一步的人话详情。zh = 界面中文。
 * 失败只说「这一步没成功」, 不贴报错原文 (Agent 会自己换办法)。
 */
export function buildWorkStepDetail(raw: WorkRaw, zh: boolean, running = false): WorkDetail {
  const d: WorkDetail = { ask: [], files: [], counts: [], items: [] };
  const out = readOutput(raw.output);
  const t = raw.tool;
  if (raw.failed) d.failed = true;
  if (running && !raw.output) d.pending = true;

  if (t === 'transcribe_recording') transcribe(d, raw, out.text, zh);
  else if (t === 'web_search' || t === 'websearch') webSearch(d, raw, out, zh);
  else if (t === 'web_fetch' || t === 'webfetch' || t === 'fetch') webFetch(d, raw, out, zh);
  else if (office(d, raw, out, zh)) { /* 文档 / 表格 / 演示稿 */ }
  else {
    askFromArgs(d, raw.args, zh);
    if (out.json) jsonFacts(d, out.json, zh);
    else preview(d, out.text);
  }
  /* 失败: 结果是报错, 不给看 */
  if (d.failed) { d.items = []; d.text = undefined; d.textFull = undefined; d.note = undefined; d.counts = []; d.more = undefined; }
  return d;
}

/**
 * 一次调用的一句话简介 —— 合并的「搜索 ×2」点开后每一次一行, 标题本身没对象时
 * 用它说清这一次查的是什么, 不写「第 1 次」。
 */
export function workStepBrief(raw: WorkRaw, zh: boolean): string {
  const a = raw.args ?? {};
  const q = str(a.query) || str(a.q) || str(a.pattern);
  if (q) return clip(oneLine(q), 60);
  if (str(a.id)) return zh ? `取全文 ${str(a.id)}` : `Full text ${str(a.id)}`;
  const url = str(a.url);
  if (url) return hostOf(url) || clip(url, 60);
  const p = pathArg(a);
  if (p) return baseName(p);
  return clip(oneLine(str(a.title) || str(a.name) || str(a.text)), 60);
}

/** 有没有可看的东西 (什么都没有就不让点, 免得点开一片空) */
export function workDetailIsEmpty(d: WorkDetail): boolean {
  return !d.failed && !d.pending && !d.ask.length && !d.files.length && !d.counts.length && !d.items.length && !d.text && !d.note;
}

export { baseName as workDetailFileName };
