import { zhToolLabel } from '../agent-timeline/mapTimeline';

const TOOL_ZH: Record<string, string> = {
  bash_output: '查看命令输出', bash_kill: '停止命令', web_search: '搜索网页', web_fetch: '打开网页',
  update_todos: '更新待办', todo_write: '更新待办', update_plan: '更新方案', ask_user: '问你一句',
  read_document: '读取文档', open_surface: '打开预览',
  /* 按需工具的统一入口; 侧栏第二行原样露「Call tool」(11-12 巡检, Work 做 PPT) */
  call_tool: '使用工具', tool_search: '准备工具',
};

/* 模型还在吐参数时, 占位卡标题就是工具名本身 (「Execute shell」) */
const BARE_TOOL_ZH: Record<string, string> = {
  execute_shell: '运行命令', bash: '运行命令', read_file: '读取文件', write_file: '写入文件', edit: '修改文件',
  edit_file: '修改文件', grep: '搜索代码', glob: '查找文件', list_directory: '查看目录', ...TOOL_ZH,
};

const CMD_VERB: Array<[RegExp, string]> = [
  [/^(?:npm|pnpm|yarn|bun)\s+(?:i|install|ci|add)\b/, '安装依赖'],
  [/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview)\b/, '启动服务'],
  [/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build\b/, '构建项目'],
  [/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|^(?:npx\s+)?(?:vitest|jest|pytest)\b/, '跑测试'],
  [/^(?:npm|pnpm|yarn)\s+(?:create|init)\b|^npx\s+create-/, '新建项目'],
  [/^python3?\s+-m\s+http\.server\b|^(?:npx\s+)?(?:serve|http-server|vite)\b/, '启动服务'],
  [/^(?:ls|tree|find)\b/, '查看目录'],
  [/^(?:cat|head|tail|less|sed\s+-n)\b/, '查看文件'],
  [/^wc\b/, '统计行数'],
  [/^(?:grep|rg)\b/, '搜索内容'],
  [/^mkdir\b/, '新建文件夹'],
  [/^(?:cp|mv)\b/, '整理文件'],
  [/^rm\b/, '删除文件'],
  [/^curl\b|^wget\b/, '访问网址'],
  [/^(?:lsof|ps|netstat)\b/, '查看端口和进程'],
  [/^(?:kill|pkill)\b/, '停止进程'],
  [/^git\b/, '查看版本记录'],
  [/^(?:python3?|node)\b/, '运行脚本'],
];

export function commandVerbZh(cmd: string): string {
  const parts = cmd.trim().split(/\s*(?:&&|;|\|\|)\s*/).map((p) => p.trim()).filter((p) => p && !/^cd\b/.test(p));
  const first = (parts[0] ?? '').split(/\s*\|\s*/)[0] ?? '';
  return CMD_VERB.find(([re]) => re.test(first))?.[1] ?? '运行命令';
}

export function zhRuntimeTitle(title: string): string {
  const t = title.replace(/^[^\p{L}\p{N}]+/u, '');
  const bare = BARE_TOOL_ZH[t.trim().toLowerCase().replace(/\s+/g, '_')];
  if (bare) return bare;
  return t
    .replace(/^Executing (\S+)/, (_, name: string) => TOOL_ZH[name] ?? zhToolLabel(name) ?? '处理中')
    /* 不把命令原文摆出来 (10-19 用户截图: 侧栏写着「运行 dir /a /s」), 小白看不懂, 一律说「运行命令」 */
    .replace(/^Running: ([\s\S]*)/, (_, cmd: string) => commandVerbZh(cmd))
    /* core 读文件的完成标题「a.ts — 101 lines read」; 路径空时只剩「101 lines read」(11-12 巡检: 胶囊步骤里漏英文) */
    .replace(/^(.+?)\s+—\s+(\d+) lines read$/, '读取 $1 · $2 行')
    .replace(/^(\d+) lines read$/, '读取 $1 行')
    .replace(/^Reading (\d+) files/, '读取 $1 个文件')
    .replace(/^Reading file/, '读取文件').replace(/^Reading /, '读取 ')
    .replace(/^Writing file/, '写入文件').replace(/^Writing /, '写入 ')
    .replace(/^Editing file/, '修改文件').replace(/^Editing /, '修改 ')
    .replace(/^Searching for /, '搜索 ').replace(/^Searching code/, '搜索代码')
    .replace(/^Listing /, '查看目录 ').replace(/^Finding files/, '查找文件');
}
