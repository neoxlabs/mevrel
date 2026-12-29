/**
 * 前台 shell 结果末尾的协议行 —— 给 harness 判读的, 不是终端输出。
 *
 * 生产端 core/tools/shell/foregroundShellExecution.ts: 跑完一律以 `[exit N]` 或
 * `[exit N / semantics / SUCCESS|FAILURE]` 收尾 (前面可能有一行 `[hint] …`),
 * 之后可能再跟 `[files written] [...]` / `[files deleted] [...]`。
 * 判读端 kernel readShellCommandResult。界面在流式输出缺席时才会拿工具结果当终端内容,
 * 这时要把这几行剥掉, 退出码另外读出来给卡片的状态标。
 */
const EXIT_LINE = /^\[exit (-?\d+)(?: \/ [\w-]+ \/ (?:SUCCESS|FAILURE))?\]$/;
const FILES_LINE = /^\[files (?:written|deleted)\] \[.*\]$/;
const HINT_LINE = /^\[hint\] /;

export function splitShellResultTail(output: string): { body: string; exitCode?: number } {
  const lines = output.split('\n');
  let end = lines.length;
  while (end > 0 && (!lines[end - 1].trim() || FILES_LINE.test(lines[end - 1].trim()))) end--;
  const exit = end > 0 ? EXIT_LINE.exec(lines[end - 1].trim()) : null;
  if (!exit) return { body: output };
  end--;
  if (end > 0 && HINT_LINE.test(lines[end - 1].trim())) end--;
  const body = lines.slice(0, end).join('\n').replace(/\n+$/, '');
  return { body: body === '(no output)' ? '' : body, exitCode: Number(exit[1]) };
}
