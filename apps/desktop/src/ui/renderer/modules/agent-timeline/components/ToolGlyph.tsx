import React from 'react';
import type { StepIconKind } from '../types';

const P: Record<string, React.ReactNode> = {
  /* 12-04 二改: 四角星被说「AI 味」—— 改圆形对话泡 + 三个点 (正在想) */
  think: <><path d="M8 2.6a5.4 5.4 0 1 1-2.55 10.16L2.6 13.4l.7-2.7A5.4 5.4 0 0 1 8 2.6Z" /><path d="M5.6 8h.01M8 8h.01M10.4 8h.01" strokeWidth="1.7" /></>,
  read: <><path d="M8 4.6C6.5 3.5 4.7 3.2 2.5 3.5v8.7c2.2-.3 4 0 5.5 1.1 1.5-1.1 3.3-1.4 5.5-1.1V3.5c-2.2-.3-4 0-5.5 1.1Z" /><path d="M8 4.6v8.7" /></>,
  grep: <><circle cx="7.2" cy="7.2" r="4.4" /><path d="m10.5 10.5 3 3" /></>,
  list: <path d="M2.5 5A1.5 1.5 0 0 1 4 3.5h2.3l1.5 1.6H12A1.5 1.5 0 0 1 13.5 6.6V11A1.5 1.5 0 0 1 12 12.5H4A1.5 1.5 0 0 1 2.5 11Z" />,
  edit: <><path d="M10.4 3.1a1.65 1.65 0 0 1 2.4 2.4L5.9 12.4l-3.3.9.9-3.3Z" /><path d="m9.3 4.2 2.4 2.4" /></>,
  add: <><path d="M9 2.5H5A1.5 1.5 0 0 0 3.5 4v8A1.5 1.5 0 0 0 5 13.5h6a1.5 1.5 0 0 0 1.5-1.5V6Z" /><path d="M9 2.5V6h3.5M8 7.8v3.4M6.3 9.5h3.4" /></>,
  run: <><rect x="2.5" y="3" width="11" height="10" rx="2" /><path d="m5.3 6.3 1.9 1.7-1.9 1.7M8.7 9.9h2.1" /></>,
  bg: <><rect x="2.5" y="3" width="11" height="10" rx="2" /><path d="m5.3 6.3 1.9 1.7-1.9 1.7" /><circle cx="10.4" cy="9.6" r="1" /></>,
  web: <><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c1.5 1.6 2.2 3.4 2.2 5.5S9.5 11.9 8 13.5M8 2.5C6.5 4.1 5.8 5.9 5.8 8s.7 3.9 2.2 5.5" /></>,
  browse: <><rect x="2.5" y="3" width="11" height="10" rx="2" /><path d="M2.5 6.2h11" /><path d="M4.6 4.6h.01M6.2 4.6h.01" /></>,
  todo: <path d="m3 4.6 1.2 1.2 2.1-2.1M3 10.6l1.2 1.2 2.1-2.1M8.6 4.8h4.9M8.6 10.8h4.9" />,
  plan: <><path d="M6 4h7.5M6 8h7.5M6 12h5" /><circle cx="3.3" cy="4" r=".7" /><circle cx="3.3" cy="8" r=".7" /><circle cx="3.3" cy="12" r=".7" /></>,
  agent: <><circle cx="8" cy="5.6" r="2.6" /><path d="M3.3 13.5c.7-2.4 2.4-3.6 4.7-3.6s4 1.2 4.7 3.6" /></>,
  image: <><rect x="2.5" y="3" width="11" height="10" rx="2" /><circle cx="6" cy="6.6" r="1.1" /><path d="m2.8 11.6 3.2-3 2.6 2.4 1.6-1.4 3 2.6" /></>,
  /* 12-04 二改: 四个方块 + 放大镜被说丑 —— 改扳手 (圆头) */
  tools: <path d="M9.9 4.3a.7.7 0 0 0 0 1l1 1a.7.7 0 0 0 1 0l2.3-2.3a3.9 3.9 0 0 1-5.2 5.2l-4.4 4.4a1.4 1.4 0 0 1-2-2l4.4-4.4a3.9 3.9 0 0 1 5.2-5.2Z" />,
  desktop: <><rect x="2" y="3" width="12" height="8" rx="1.2" /><path d="M6 13.5h4M8 11v2.5" /></>,
  memory: <path d="M8 2.5c-3 0-5 1.8-5 4.3 0 1.6.9 2.8 2 3.5V13l2.2-1.5c.3 0 .5.1.8.1 3 0 5-1.8 5-4.3S11 2.5 8 2.5Z" />,
  git: <><circle cx="5" cy="4" r="1.5" /><circle cx="5" cy="12" r="1.5" /><circle cx="11" cy="6.5" r="1.5" /><path d="M5 5.5v5M11 8c0 2-2 2.5-4.5 3" /></>,
  test: <><path d="M6 2.5h4M6.5 2.5v4L3.5 12a1 1 0 0 0 .9 1.5h7.2a1 1 0 0 0 .9-1.5L9.5 6.5v-4" /><path d="M5 10h6" /></>,
  sheet: <><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M2.5 6.2h11M2.5 9.8h11M6.5 2.5v11" /></>,
  doc: <><path d="M4.5 2.5h4.5l2.5 2.5v8.5h-7z" /><path d="M6.5 7h3M6.5 9h3M6.5 11h2" /></>,
  slides: <><rect x="2" y="3" width="12" height="8" rx="1.2" /><path d="M8 11v2.5M5.5 13.5h5M5 6h4M5 8h2.5" /></>,
  clock: <><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></>,
  plug: <path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11.5v2" />,
  group: <path d="M8 2.6 13.4 5.3 8 8 2.6 5.3ZM2.6 8 8 10.7 13.4 8M2.6 10.7 8 13.4l5.4-2.7" />,
  dot: <circle cx="8" cy="8" r="2" />,
  /* 办公动词 (11-17): 转写 = 话筒, 核对 = 盾牌勾 */
  mic: <><rect x="6" y="2" width="4" height="7.5" rx="2" /><path d="M3.8 8a4.2 4.2 0 0 0 8.4 0M8 12.2v1.8" /></>,
  template: <><path d="M4.5 2.5h4.5l2.5 2.5v8.5h-7z" /><circle cx="8" cy="9.5" r="1.8" /></>,
  pdf: <><path d="M4.5 2.5h4.5l2.5 2.5v8.5h-7z" /><path d="M9 2.5V5h2.5" /></>,
  verify: <><path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z" /><path d="m5.8 8 1.6 1.6 3.1-3.1" /></>,
  ask: <><path d="M2.5 4.5h11v6h-6l-3 2.5v-2.5h-2z" /><path d="M7 6.3a1.2 1.2 0 1 1 1.6 1.1c-.4.2-.6.5-.6.9M8 9.6v.1" /></>,
};

const BY_VERB: Array<[RegExp, string]> = [
  [/^思考|^Thought|^Thinking/, 'think'],
  [/^询问|^问你|^Ask/, 'ask'],
  /* 办公白话动词 (workPlainPresentation) */
  [/^转写|^Transcribe/, 'mic'],
  [/^核对|^Check document|^Verify/, 'verify'],
  [/^取文书范本|^Court template/, 'template'],
  [/^转成 PDF|^Convert to PDF/, 'pdf'],
  [/^查看文档|^Review document/, 'read'],
  [/^出修订稿|^Redline/, 'edit'],
  [/^上网查|^Search the web/, 'web'],
  [/^看网页|^在右侧打开|^Opened/, 'browse'],
  [/^查看|^看文档/, 'read'],
  [/^写好|^Wrote/, 'add'],
  /* 表格 / 文档 / 演示稿的动词先认 —— 「写入单元格」「新建工作簿」别落到通用的「写入 / 新建」 */
  [/单元格|工作簿|表格/, 'sheet'],
  [/段落|替换文本|文档|PDF/, 'doc'],
  [/演示稿|幻灯片/, 'slides'],
  [/^后台|^Background/, 'bg'],
  /* 过去式 (组头摘要「Ran 2 commands」「Edited files」) 也要认, 不然组头落回兜底图标 */
  [/^运行|^跑了|^Run|^Ran\b/, 'run'],
  [/^读取|^读了|^Read|^读文档|^看表格/, 'read'],
  [/^搜索|^搜代码|^Search|^Grep/, 'grep'],
  [/^列目录|^文件树|^List|^File tree|^Explor/, 'list'],
  [/^编辑|^修改|^改了|^Edit/, 'edit'],
  [/^新建|^写入|^Write|^Wrote|^Create/, 'add'],
  [/^联网搜索|^网络搜索|^Web search/, 'web'],
  [/^打开网页|^操作|^浏览|^Open page/, 'browse'],
  [/^待办|^Todo/, 'todo'],
  [/^更新计划|^计划|^方案|^plan/i, 'plan'],
  [/Agent$|^子 Agent|^团队/, 'agent'],
  [/^出图|^改图|^Generate image/, 'image'],
  [/^找工具|^Tool search|^用技能|^Use skill/, 'tools'],
  [/^操作电脑|^Computer/, 'desktop'],
  [/^记住|^想起|^记忆|^Memory/, 'memory'],
  [/^Git|^提交|^切分支/, 'git'],
  [/^跑测试|^Run tests|^Lint|^查问题/, 'test'],
  [/表格/, 'sheet'],
  [/文档/, 'doc'],
  [/演示稿/, 'slides'],
  [/^定时|^提醒|^过会儿/, 'clock'],
];

const BY_KIND: Partial<Record<StepIconKind, string>> = {
  thinking: 'think', read: 'read', folder: 'list', file: 'read', terminal: 'run', web: 'web',
  edit: 'edit', diff: 'edit', generate: 'image', search: 'grep', test: 'test', skill: 'tools',
  computer: 'desktop', plugin: 'plug', task: 'todo', project: 'list', database: 'sheet',
};

export function toolGlyphName(verb: string, kind?: StepIconKind): string {
  for (const [re, name] of BY_VERB) if (re.test(verb)) return name;
  return (kind && BY_KIND[kind]) || 'dot';
}

export const ToolGlyph: React.FC<{ name: string; size?: number }> = ({ name, size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="nx-tglyph"
    fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
    {P[name] ?? P.dot}
  </svg>
);
