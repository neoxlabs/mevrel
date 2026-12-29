/**
 * 外部 Agent 权限档 (V-24): 每家 × 每档拼出来的启动参数; 用户自己的配置更严时不放宽。
 *   只拼参数、读临时目录里造的配置文件, 不起任何外部 Agent。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { HUB_AGENTS, hubAgent, resolveHubDefinition, type HubAgentId } from '../catalog.js';
import { buildArgs } from '../../plugins/externalAgent/runner.js';
import {
  PERMISSION_TIERS, TIER_ARGS, opencodeHasAsk, parseJsonc, permissionArgs, readUserRules, tierFromSession,
  type PermissionTier, type RulesContext,
} from '../permissionTier.js';
import { dispatchPermission } from '../dispatchPermission.js';
import { ApprovalModeResolver } from '../../../../../packages/core/src/server/services/approvalModeResolver.js';

/** 这一档 → 真正的 argv (不点名模型, 任务书 "do it") */
function argv(id: HubAgentId, tier: PermissionTier): string[] | string {
  const r = permissionArgs(id, tier);
  if ('refused' in r) return r.refused;
  return buildArgs(resolveHubDefinition(hubAgent(id)!, {}, () => '/p/m.yml', r.args).argsTemplate, { prompt: 'do it', workdir: '/w' });
}

describe('会话审批模式 → 档位', () => {
  it('默认 / 每步都问 = 工作区档; 都不问 = 全自动; 计划模式 = 只读', () => {
    expect(tierFromSession(undefined)).toBe('workspace');
    expect(tierFromSession('auto')).toBe('workspace');
    expect(tierFromSession('manual')).toBe('workspace');
    expect(tierFromSession('dangerous')).toBe('full');
    expect(tierFromSession('dangerous', true)).toBe('readonly');
  });
});

describe('每家 × 每档的启动参数', () => {
  const EXPECTED: Record<HubAgentId, Record<PermissionTier, string[] | string>> = {
    /* WorkBuddy 的 CodeBuddy CLI: 跟 Claude Code 同一套参数 */
    workbuddy: {
      readonly: ['-p', 'do it', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'plan'],
      workspace: ['-p', 'do it', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto'],
      full: ['-p', 'do it', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions'],
    },
    claude_code: {
      readonly: ['-p', 'do it', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'plan'],
      workspace: ['-p', 'do it', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto'],
      full: ['-p', 'do it', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions'],
    },
    codex: {
      readonly: ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', 'do it'],
      workspace: ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', 'do it'],
      full: ['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', 'do it'],
    },
    antigravity: {
      readonly: ['-p', 'do it', '--output-format', 'stream-json', '--mode', 'plan'],
      workspace: ['-p', 'do it', '--output-format', 'stream-json', '--mode', 'auto', '--sandbox'],
      full: ['-p', 'do it', '--output-format', 'stream-json', '--dangerously-skip-permissions'],
    },
    kimi_code: {
      readonly: 'Kimi Code 不支持只读运行，这次没派。',
      workspace: ['-p', 'do it', '--output-format', 'stream-json'],
      full: ['-p', 'do it', '--output-format', 'stream-json'],
    },
    zcode: {
      readonly: ['--prompt', 'do it', '--output-format', 'stream-json', '--mode', 'plan'],
      workspace: ['--prompt', 'do it', '--output-format', 'stream-json', '--mode', 'edit'],
      full: ['--prompt', 'do it', '--output-format', 'stream-json', '--mode', 'yolo'],
    },
    opencode: {
      readonly: ['run', '--format', 'json', '--agent', 'plan', 'do it'],
      workspace: ['run', '--format', 'json', 'do it'],
      full: ['run', '--format', 'json', '--auto', 'do it'],
    },
    deepseek_harness: {
      readonly: 'DeepSeek Harness 不支持只读运行，这次没派。',
      workspace: ['--profile', 'headless', 'do it'],
      full: ['--profile', 'headless', 'do it'],
    },
    pi: {
      readonly: ['--mode', 'json', '--tools', 'read,grep,find,ls', 'do it'],
      workspace: ['--mode', 'json', 'do it'],
      full: ['--mode', 'json', 'do it'],
    },
  };

  for (const a of HUB_AGENTS) {
    for (const tier of PERMISSION_TIERS) {
      it(`${a.id} · ${tier}`, () => {
        const r = permissionArgs(a.id, tier, {}, a.def.displayName.zh ?? a.def.displayName.en);
        const got = 'refused' in r ? r.refused : buildArgs(resolveHubDefinition(a, {}, undefined, r.args).argsTemplate, { prompt: 'do it', workdir: '/w' });
        expect(got).toEqual(EXPECTED[a.id][tier]);
      });
    }
  }

  it('不给档位 = 工作区档 (默认); 不再用一刀切的 yolo / 废弃的 --full-auto', () => {
    for (const a of HUB_AGENTS) {
      const def = buildArgs(resolveHubDefinition(a, {}, () => '/p/m.yml').argsTemplate, { prompt: 'do it', workdir: '/w' });
      expect(def, a.id).toEqual(argv(a.id, 'workspace'));
      for (const yolo of ['--full-auto', '--dangerously-skip-permissions', '--dangerously-bypass-approvals-and-sandbox', 'bypassPermissions', 'yolo', '--auto']) {
        expect(def, `${a.id} ${yolo}`).not.toContain(yolo);
      }
    }
  });

  it('每家都在表里, 全自动档只有显式选了才出现', () => {
    expect(Object.keys(TIER_ARGS).sort()).toEqual(HUB_AGENTS.map((a) => a.id).sort());
  });

  it('权限参数跟配置档 / 推理强度 / 模型一起时位置对 (任务书仍在最后)', () => {
    const codex = resolveHubDefinition(hubAgent('codex')!, { profile: 'neox-a6', effort: 'high' }, undefined, TIER_ARGS.codex.readonly!);
    expect(buildArgs(codex.argsTemplate, { prompt: 'do it', model: 'gpt-x', workdir: '/w' }))
      .toEqual(['exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', '--profile', 'neox-a6', '--model', 'gpt-x', '-c', 'model_reasoning_effort="high"', 'do it']);
    const agy = resolveHubDefinition(hubAgent('antigravity')!, { effort: 'low' }, undefined, TIER_ARGS.antigravity.full!);
    expect(buildArgs(agy.argsTemplate, { prompt: 'do it', model: 'g', workdir: '/w' }))
      .toEqual(['--effort', 'low', '-p', 'do it', '--output-format', 'stream-json', '--dangerously-skip-permissions', '--model', 'g']);
  });
});

describe('用户自己的配置更严 → 不放宽 (只读配置, 不改)', () => {
  let dir: string;
  let home: string;
  let repo: string;
  const ctx = (extra: Partial<RulesContext> = {}): RulesContext => ({ cwd: repo, home, env: {}, claudeManagedSettings: path.join(dir, 'no-managed.json'), ...extra });
  const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const final = (id: HubAgentId, tier: PermissionTier, c = ctx()) => {
    const r = permissionArgs(id, tier, readUserRules(id, c));
    return 'refused' in r ? r.refused : r.args;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perm-tier-'));
    home = path.join(dir, 'home');
    repo = path.join(dir, 'repo');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('没有任何配置: 照档位给', () => {
    for (const a of HUB_AGENTS) expect(readUserRules(a.id, ctx()), a.id).toEqual({});
    expect(final('codex', 'full')).toEqual(['--dangerously-bypass-approvals-and-sandbox']);
  });

  it('Codex: sandbox_mode = "read-only" → 只读; workspace-write → 不给全放行', () => {
    const cfg = path.join(home, '.codex', 'config.toml');
    write(cfg, 'model = "gpt-x"\nsandbox_mode = "read-only"\n\n[sandbox_workspace_write]\nnetwork_access = false\n');
    expect(final('codex', 'workspace')).toEqual(['--sandbox', 'read-only']);
    expect(final('codex', 'full')).toEqual(['--sandbox', 'read-only']);
    const r = permissionArgs('codex', 'full', readUserRules('codex', ctx()));
    expect(r).toMatchObject({ tier: 'readonly', capped: { from: cfg, to: 'readonly' } });
    write(cfg, 'sandbox_mode = "workspace-write"\n');
    expect(final('codex', 'full')).toEqual(['--sandbox', 'workspace-write']);
    /* 用户的更松不跟: 我们这一档更严就按我们的 */
    write(cfg, 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n');
    expect(final('codex', 'workspace')).toEqual(['--sandbox', 'workspace-write']);
    expect(final('codex', 'full')).toEqual(['--dangerously-bypass-approvals-and-sandbox']);
  });

  it('Codex: approval_policy 不是 never (希望危险的先问) → 不给绕过审批 + 沙箱的那一档', () => {
    write(path.join(home, '.codex', 'config.toml'), 'approval_policy = "on-request"\n');
    expect(final('codex', 'full')).toEqual(['--sandbox', 'workspace-write']);
    expect(final('codex', 'workspace')).toEqual(['--sandbox', 'workspace-write']);
  });

  it('Codex: 配置档 (<profile>.config.toml)、仓库的 .codex/config.toml、换过的 CODEX_HOME 都认', () => {
    const alt = path.join(dir, 'codex-b');
    write(path.join(alt, 'neox-a6.config.toml'), 'sandbox_mode = "read-only"\n');
    expect(final('codex', 'workspace', ctx({ configDir: alt }))).toEqual(['--sandbox', 'workspace-write']);
    expect(final('codex', 'workspace', ctx({ configDir: alt, profile: 'neox-a6' }))).toEqual(['--sandbox', 'read-only']);
    write(path.join(repo, '.codex', 'config.toml'), 'sandbox_mode = "read-only"\n');
    expect(final('codex', 'workspace')).toEqual(['--sandbox', 'read-only']);
  });

  it('Claude: 自己的 defaultMode 更严 → 不传 --permission-mode (用它自己的); 只读档照样 plan', () => {
    write(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', deny: ['Bash(rm *)'] } }));
    expect(final('claude_code', 'workspace')).toEqual([]);
    expect(final('claude_code', 'full')).toEqual([]);
    expect(final('claude_code', 'readonly')).toEqual(['--permission-mode', 'plan']);
    write(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } }));
    expect(final('claude_code', 'workspace')).toEqual([]);
    /* 它自己的更松: 照我们的档 */
    write(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }));
    expect(final('claude_code', 'workspace')).toEqual(['--permission-mode', 'auto']);
  });

  it('Claude: 项目 / 本地 / 管理员配置也算; 关了 bypass 就不给全放行; 配置坏了按工作区档', () => {
    write(path.join(repo, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
    expect(final('claude_code', 'workspace')).toEqual([]);
    fs.rmSync(path.join(repo, '.claude'), { recursive: true });
    const managed = path.join(dir, 'managed.json');
    write(managed, JSON.stringify({ permissions: { disableBypassPermissionsMode: 'disable' } }));
    expect(final('claude_code', 'full', ctx({ claudeManagedSettings: managed }))).toEqual(['--permission-mode', 'auto']);
    write(managed, '{ not json');
    expect(final('claude_code', 'full', ctx({ claudeManagedSettings: managed }))).toEqual(['--permission-mode', 'auto']);
    /* 换过的 CLAUDE_CONFIG_DIR (仓库钉的另一个账号) */
    const alt = path.join(dir, 'claude-b');
    write(path.join(alt, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'dontAsk' } }));
    expect(final('claude_code', 'workspace', ctx({ configDir: alt }))).toEqual([]);
  });

  it('agy: agentMode 更严 → 不传 --mode / 不给全放行, --sandbox 照留; 写了 ask / deny 规则 → 不给全放行', () => {
    const f = path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
    write(f, '{ // 用户自己的\n "agentMode": "accept-edits",\n}');
    expect(final('antigravity', 'workspace')).toEqual(['--sandbox']);
    expect(final('antigravity', 'full')).toEqual([]);
    expect(final('antigravity', 'readonly')).toEqual(['--mode', 'plan']);
    write(f, JSON.stringify({ agentMode: 'auto', permissions: { allow: ['command(git)'], deny: ['command(rm)'] } }));
    expect(final('antigravity', 'full')).toEqual(['--mode', 'auto', '--sandbox']);
    write(f, JSON.stringify({ permissions: { allow: ['command(git)'] } }));
    expect(final('antigravity', 'full')).toEqual(['--dangerously-skip-permissions']);
  });

  it('OpenCode: 配置里写了「问」→ 不加 --auto (它会把「问」一律批掉); 工作区档本来就不加', () => {
    expect(final('opencode', 'full')).toEqual(['--auto']);
    write(path.join(repo, 'opencode.jsonc'), '{\n  // 推送前问我\n  "permission": { "bash": { "git push *": "ask", "*": "allow" }, },\n}\n');
    expect(final('opencode', 'full')).toEqual([]);
    expect(final('opencode', 'workspace')).toEqual([]);
    expect(final('opencode', 'readonly')).toEqual(['--agent', 'plan']);
    fs.rmSync(path.join(repo, 'opencode.jsonc'));
    /* 全局配置 (XDG) 里的 agent 级规则 / v2 的 permissions 规则数组 */
    write(path.join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ agent: { build: { permission: { edit: 'ask' } } } }));
    expect(final('opencode', 'full')).toEqual([]);
    fs.rmSync(path.join(home, '.config'), { recursive: true });
    write(path.join(repo, '.opencode', 'opencode.json'), JSON.stringify({ permissions: [{ action: 'shell', resource: '*', effect: 'ask' }] }));
    expect(final('opencode', 'full')).toEqual([]);
    fs.rmSync(path.join(repo, '.opencode'), { recursive: true });
    /* 只写了 deny: 它自己每一档都认, 不用收 */
    write(path.join(repo, 'opencode.json'), JSON.stringify({ permission: { bash: { 'rm *': 'deny' } } }));
    expect(final('opencode', 'full')).toEqual(['--auto']);
    expect(final('opencode', 'full', ctx({ env: { OPENCODE_PERMISSION: '{"edit":"ask"}' } }))).toEqual([]);
  });

  it('JSONC 小解析: 注释 / 结尾逗号去掉, 字符串里的 // 不动', () => {
    expect(parseJsonc('{"u": "http://x//y", /* c */ "a": [1,2,],}')).toEqual({ u: 'http://x//y', a: [1, 2] });
    expect(opencodeHasAsk({ bash: { 'git *': 'ask' } })).toBe(true);
    expect(opencodeHasAsk('allow')).toBe(false);
  });
});

describe('派活那一刻: 跟会话审批模式 + Hub 覆盖', () => {
  let dir: string;
  const realHome = process.env.HOME;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perm-dispatch-'));
    process.env.HOME = dir;
  });
  afterEach(() => {
    process.env.HOME = realHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('会话「都不问」→ 全自动; 改回默认 → 工作区档; Hub 里单独选的压过会话', () => {
    const resolver = new ApprovalModeResolver({ agentApprovalMode: 'auto' });
    const oc = hubAgent('opencode')!;
    expect(dispatchPermission(oc, {}, { sessionId: 's1', cwd: dir })).toEqual({ tier: 'workspace', args: [] });
    resolver.setScopedMode('s1', 'dangerous');
    expect(dispatchPermission(oc, {}, { sessionId: 's1', cwd: dir })).toEqual({ tier: 'full', args: ['--auto'] });
    expect(dispatchPermission(oc, {}, { sessionId: 's2', cwd: dir })).toEqual({ tier: 'workspace', args: [] });
    expect(dispatchPermission(oc, { permission: 'readonly' }, { sessionId: 's1', cwd: dir })).toEqual({ tier: 'readonly', args: ['--agent', 'plan'] });
    expect(dispatchPermission(hubAgent('kimi_code')!, { permission: 'readonly' }, { cwd: dir })).toEqual({ refused: 'Kimi Code 不支持只读运行，这次没派。' });
  });
});
