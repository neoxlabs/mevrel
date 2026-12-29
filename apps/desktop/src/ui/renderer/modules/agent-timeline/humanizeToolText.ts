/**
 * 工具 / 错误回来的英文短句 → 给用户看的人话 (12-11 全组件巡检)
 * ═══════════════════════════════════════════════════════════════════════════
 * 巡检时在展开的行里看到的: 「Edited WarningStats.vue: 1 replacement(s) at line 226」「Command not allowed」
 * 「ENOENT: no such file or directory, open '/tmp/x.png'」「string_not_found」「[interrupted — the turn was
 * stopped before this tool returned]」「run_format failed with exit code 254」…… 一中一英、程序员话
 * (见 memory「异常提示要像商业产品」)。这些都是工具写给模型的原文, 模型那边照旧拿原文;
 * 这里只改界面上那一份。认不出的原样返回, 不猜。
 *
 * 只处理「整句就是这一件事」的短句 —— 长输出 (终端日志 / 文件内容) 里出现同样字样不动。
 */

const zh = () => {
  try { return (document.documentElement.lang || navigator.language || '').toLowerCase().startsWith('zh'); } catch { return true; }
};

type Rule = [RegExp, (m: RegExpMatchArray) => string | null];

const RULES: Rule[] = [
  /* 编辑成功的回执: 行上已经写了改的哪个文件 */
  [/^Edited\s+(.+?):\s*(\d+)\s+replacement\(s\)(?:\s+at\s+line\s+(\d+))?\.?$/i,
    (m) => `改了 ${m[2]} 处${m[3] ? ` · 第 ${m[3]} 行` : ''}`],
  /* 批量读的生命周期摘要, 没信息量 */
  [/^Completed\s+\d+\s+items?,\s*\d+\s+chars?\s+total\.?$/i, () => null],
  [/^Code executed successfully\.?$/i, () => '执行完成'],
  [/^\[?interrupted\s*[—-]+\s*the turn was stopped before this tool returned\]?$/i, () => '已停止，这一步没有等到结果'],
  [/^Command not allowed\.?$/i, () => '这条命令不允许执行'],
  [/^(?:fatal:\s*)?Not a git repository(?::\s*Not a git repository)?\.?$/i, () => '这里不是 Git 仓库'],
  [/^File is not tracked by any git repository\.?$/i, () => '这个文件不在 Git 仓库里'],
  [/^string_not_found$/i, () => '没找到要替换的原文'],
  [/^No browser surface is open\b.*$/i, () => '浏览器还没打开'],
  [/^LLM returned empty summary\.?$/i, () => '压缩没有生成摘要'],
  [/^Request failed with status code (\d{3})$/i, (m) => `请求失败（${m[1]}）`],
  /* kernel 的收尾原因 (runner.ts 末尾 / 工具调用校验) */
  [/^Stopped: the last few steps made no progress\.?$/i, () => '已停下：最近几步没有进展'],
  [/^Stopped: the model service kept failing\.?$/i, () => '已停下：模型服务连续出错'],
  [/^The model service sent an inconsistent tool call\.?$/i, () => '模型服务返回的工具调用前后不一致，已停下'],
  [/^The model service sent conflicting tool calls\. They were not run\.?$/i, () => '模型服务返回的工具调用互相冲突，没有执行'],
  [/^([a-z_]+) failed with exit code (\d+)\.?$/i, (m) => `失败，退出码 ${m[2]}`],
  [/^(?:[✗×x]\s*)?(?:(.{1,12})[:：]\s*)?ENOENT: no such file or directory,?\s*\w*\s*'([^']+)'$/i,
    (m) => `${m[1] ? `${m[1]}：` : ''}文件不存在 ${m[2]}`],
  [/^(?:[✗×x]\s*)?(?:(.{1,12})[:：]\s*)?EPERM: operation not permitted,?\s*\w*\s*'([^']+)'$/i,
    (m) => `${m[1] ? `${m[1]}：` : ''}没有权限访问 ${m[2]}`],
  [/^(?:[✗×x]\s*)?(?:(.{1,12})[:：]\s*)?EACCES: permission denied,?\s*\w*\s*'([^']+)'$/i,
    (m) => `${m[1] ? `${m[1]}：` : ''}没有权限访问 ${m[2]}`],
];

/** 认得的短句换成人话; null = 这句没信息量, 不用显示; 认不出原样返回 */
export function humanizeToolText(s: string): string | null {
  if (!zh()) return s;
  const t = s.trim().replace(/^[\p{Extended_Pictographic}️\s]+/u, '');
  if (!t || t.length > 600 || t.includes('\n')) return s;
  for (const [re, fn] of RULES) {
    const m = t.match(re);
    if (m) return fn(m);
  }
  return t === s.trim() ? s : t;
}
