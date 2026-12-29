/**
 * 续上 (E-02 · A-06): 外部 Agent 再派一次时接上它自己上一轮的会话, 而不是从零读一遍仓库。
 *
 *   每家的续上写法 (见 capabilities.ts 的 resume.how):
 *     Codex       codex exec [exec 的选项] resume <thread_id> <prompt>   (resume 是 exec 的子命令, 父级选项要在它前面)
 *     Claude Code claude -p <prompt> --resume <session_id> …
 *     Antigravity agy -p <prompt> --conversation <id> …
 *     OpenCode    opencode run --session <id> …
 *     WorkBuddy   codebuddy -p <prompt> --resume <session_id> …
 *   其他家不支持 → 返回 null, 调用方走交接包 (E-03)。
 */

const SAFE_ID = /^[A-Za-z0-9._:-]{4,200}$/;

export function resumeSupported(agentId: string): boolean {
  return ['codex', 'claude_code', 'claude', 'antigravity', 'agy', 'opencode', 'workbuddy'].includes(agentId);
}

/** 在已经展开好的参数上加续上; 认不出 / id 不像样 → null (别拿可疑字符串拼命令行) */
export function withResume(agentId: string, args: readonly string[], resumeId: string): string[] | null {
  if (!SAFE_ID.test(resumeId) || !resumeSupported(agentId)) return null;
  const a = [...args];
  switch (agentId) {
    case 'codex': {
      if (a[0] !== 'exec') return null;
      /* prompt 是最后一个参数 (argsTemplate 里 {{prompt}} 在末尾); resume 子命令插在它前面 */
      const prompt = a.pop();
      if (prompt === undefined) return null;
      /* --profile 是全局选项, exec resume 不认: 留在 exec 层就行, 别的选项照旧 */
      return [...a, 'resume', resumeId, prompt];
    }
    case 'claude_code':
    case 'claude':
    /* C-19 WorkBuddy 的 CodeBuddy CLI 跟 Claude Code 同一套: -p … --resume <session_id> (codebuddy --help 2.187.0) */
    case 'workbuddy':
      return [...a, '--resume', resumeId];
    case 'antigravity':
    case 'agy':
      return [...a, '--conversation', resumeId];
    case 'opencode': {
      const i = a.indexOf('run');
      if (i < 0) return null;
      a.splice(i + 1, 0, '--session', resumeId);
      return a;
    }
    default:
      return null;
  }
}
