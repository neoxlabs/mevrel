
import type { PluginExternalAgentDefinition } from '@mevrel/platform/shared/plugin-external-agent.js';
import { TIER_ARGS, type PermissionTier } from './permissionTier.js';

export type HubAgentId = 'claude_code' | 'codex' | 'antigravity' | 'kimi_code' | 'zcode' | 'workbuddy' | 'opencode' | 'deepseek_harness' | 'pi';

export type HubAgent = {
  id: HubAgentId;
  /** 界面用的 logo (renderer 的 assets/plugin-logos/<logo>) */
  logo: string;
  homepage: string;
  /** 一条能直接在终端里跑的安装命令; 没有就是去官网下 App */
  install: { command?: string; url?: string };
  /** 登录 / 配置服务商的命令 (在 Neox 的终端里跑, 交互由用户自己完成) */
  login?: string;
  /** 支持在 Hub 里给它指定「配置档」(Codex --profile) */
  supportsProfile?: boolean;
  /** 能用环境变量接第三方接口: Hub 里填地址 + 密钥, 派活时注入 (DSH / Claude Code) */
  apiEnv?: { base: string; key: string };
  /** 推理强度能调 (Codex: -c model_reasoning_effort=…) */
  efforts?: readonly string[];
  /** 推理强度怎么传: codex-config = `-c model_reasoning_effort="…"` (默认); flag = `--effort …` (agy / Claude Code) */
  effortVia?: 'codex-config' | 'flag';
  /** 模型只能靠配置叠加层指定 (DSH headless 没有 --model) */
  modelViaPatch?: boolean;
  /** 常用模型 (列表里给用户点选; 本机配置里读到的会排在前面) */
  knownModels?: readonly string[];
  def: PluginExternalAgentDefinition;
};

const NO_LIMIT = 7 * 24 * 60 * 60 * 1000;

export const HUB_AGENTS: readonly HubAgent[] = [
  {
    id: 'claude_code',
    logo: 'claude-code.png',
    homepage: 'https://claude.com/claude-code',
    install: { command: 'npm i -g @anthropic-ai/claude-code' },
    login: 'claude',
    apiEnv: { base: 'ANTHROPIC_BASE_URL', key: 'ANTHROPIC_AUTH_TOKEN' },
    knownModels: ['sonnet', 'opus', 'haiku'],
    /* A-18: `claude --effort <level>` (本机 2.1.322 的帮助串: low / medium / high / xhigh / max), 本次会话有效, 盖过 settings.json 的 effortLevel;
     * 模型照旧 --model (别名 sonnet / opus 或全名)。effort 就是它的思考深度 —— 旧的 --max-thinking-tokens 已废弃 */
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    effortVia: 'flag',
    def: {
      id: 'claude_code',
      displayName: { en: 'Claude Code', zh: 'Claude Code' },
      description: {
        en: 'Delegate a self-contained coding task to Claude Code on this machine (the user\'s own Claude subscription or API key).',
        zh: '把一份自包含的编码任务交给本机的 Claude Code（用户自己的 Claude 订阅或 API Key）。适合方案设计、大块重构、代码审查。',
      },
      command: 'claude',
      detect: { args: ['--version'], installHint: { en: 'Install: npm i -g @anthropic-ai/claude-code, then run `claude` once to sign in.', zh: '安装：npm i -g @anthropic-ai/claude-code，然后运行一次 `claude` 登录。' } },
      /* {{permission}} = 权限档 (permissionTier.ts, V-24): 默认 --permission-mode auto; -p 下要批的被拒, 不会卡住 */
      argsTemplate: ['-p', '{{prompt}}', '--output-format', 'stream-json', '--verbose', '{{permission}}', '--model', '{{model}}'],
      streamFormat: 'claude-stream-json',
      isolation: 'worktree',
      timeoutMs: NO_LIMIT,
    },
  },
  {
    id: 'codex',
    logo: 'codex.svg',
    homepage: 'https://developers.openai.com/codex',
    install: { command: 'npm i -g @openai/codex' },
    login: 'codex login',
    supportsProfile: true,
    efforts: ['low', 'medium', 'high'],
    def: {
      id: 'codex',
      displayName: { en: 'Codex', zh: 'Codex' },
      description: {
        en: 'Delegate a self-contained coding task to the Codex CLI on this machine.',
        zh: '把一份自包含的编码任务交给本机的 Codex CLI。适合想清楚要做什么、希望它独立完成一整块改动的场景。',
      },
      command: 'codex',
      detect: { args: ['--version'], installHint: { en: 'Install: npm i -g @openai/codex, then `codex login`.', zh: '安装：npm i -g @openai/codex，然后 `codex login`。' } },
      /* {{permission}} 默认 --sandbox workspace-write (exec 不问, 越界的命令被沙箱拦); --full-auto 已废弃。
       * {{profile}} 由 Hub 设置展开 (见 resolveHubDefinition) */
      argsTemplate: ['exec', '--json', '--skip-git-repo-check', '{{permission}}', '--profile', '{{profile}}', '--model', '{{model}}', '{{prompt}}'],
      streamFormat: 'codex-json',
      isolation: 'worktree',
      timeoutMs: NO_LIMIT,
    },
  },
  {
    /* 11-23 Director: 直接调用户自己装的 `agy` 命令行 (官方 headless: -p + stream-json), 用它自己缓存的 Google 登录;
     * Google 论坛官方答复这是支持的用法。我们只起进程读输出, 不碰账号。 */
    id: 'antigravity',
    logo: 'antigravity.png',
    homepage: 'https://antigravity.google/docs/cli/headless/',
    install: { command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' },
    login: 'agy',
    knownModels: ['gemini-3.8-flash-medium', 'gemini-3.8-flash-high', 'gemini-4-carbon-high'],
    /* agy --help (1.5.10): --effort low|medium|high|xhigh|max */
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    effortVia: 'flag',
    def: {
      id: 'antigravity',
      displayName: { en: 'Antigravity', zh: 'Antigravity' },
      description: {
        en: 'Delegate a self-contained coding task to the Antigravity CLI (agy) on this machine (the user\'s own Google sign-in). Good at front-end and UI work.',
        zh: '把一份自包含的编码任务交给本机的 Antigravity 命令行 agy（用户自己的 Google 登录）。擅长前端、页面。',
      },
      command: 'agy',
      detect: { args: ['--version'], installHint: { en: 'Install: curl -fsSL https://antigravity.google/cli/install.sh | bash, then run `agy` once to sign in.', zh: '安装：curl -fsSL https://antigravity.google/cli/install.sh | bash，然后运行一次 `agy` 登录。' } },
      /* 装脚本可能没把目录加进 GUI 进程的 PATH */
      /* ~/.gemini/bin/agy = 官方安装脚本的位置 (2026-11 本机 1.5.10 就在这) */
      hostPaths: ['~/.gemini/bin/agy', '~/.local/bin/agy', '~/.antigravity/bin/agy', '~/.gemini/antigravity-cli/bin/agy', '/opt/homebrew/bin/agy', '/usr/local/bin/agy'],
      /* {{permission}} 默认 --mode auto --sandbox (headless 要批的被拒、不卡); 进程 cwd 就是工作目录 (agy 没有 --cwd) */
      argsTemplate: ['-p', '{{prompt}}', '--output-format', 'stream-json', '{{permission}}', '--model', '{{model}}'],
      streamFormat: 'agy-stream-json',
      isolation: 'worktree',
      timeoutMs: NO_LIMIT,
    },
  },
  {
    id: 'kimi_code',
    logo: 'kimi-code.svg',
    homepage: 'https://www.kimi.com/code',
    install: { command: 'npm i -g @moonshot-ai/kimi-code' },
    login: 'kimi login',
    def: {
      id: 'kimi_code',
      displayName: { en: 'Kimi Code', zh: 'Kimi Code' },
      description: {
        en: 'Delegate a self-contained coding task to the Kimi Code CLI on this machine. model is a model alias from its config.toml.',
        zh: '把一份自包含的编码任务交给本机的 Kimi Code CLI。model 是它 config.toml 里的模型别名；不传用它的默认模型。',
      },
      command: 'kimi',
      detect: { args: ['--version'], installHint: { en: 'Install: npm i -g @moonshot-ai/kimi-code, then `kimi login`.', zh: '安装：npm i -g @moonshot-ai/kimi-code，然后 `kimi login`。' } },
      argsTemplate: ['-p', '{{prompt}}', '--output-format', 'stream-json', '-m', '{{model}}'],
      streamFormat: 'kimi-stream-json',
      isolation: 'worktree',
      timeoutMs: NO_LIMIT,
    },
  },
  {
    id: 'zcode',
    logo: 'zcode.png',
    homepage: 'https://zcode.z.ai',
    install: { url: 'https://zcode.z.ai/en/docs/install' },
    def: {
      id: 'zcode',
      displayName: { en: 'ZCode', zh: 'ZCode' },
      description: {
        en: 'Delegate a self-contained coding task to ZCode (Z.ai) on this machine. It uses the model chosen in the ZCode app.',
        zh: '把一份自包含的编码任务交给本机的 ZCode（智谱）。用 ZCode App 里选好的模型。',
      },
      command: 'zcode',
      detect: { args: ['--version'], installHint: { en: 'Install the ZCode desktop app from zcode.z.ai — the CLI ships inside it.', zh: '从 zcode.z.ai 装 ZCode 桌面 App，命令行就在 App 里。' } },
      /* CLI 只随桌面 App 装, 不进 PATH; 它自己找不到随 App 带的服务商清单, 要指给它 */
      hostPaths: ['/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs', '~/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs'],
      /* 11-27 登录凭据走系统钥匙串: launchEnv.resolveLaunch 给 node 挂 zcodeShim 钩子 (钥匙串模块只在 App 的 asar 里) */
      hostEnv: { ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: '/Applications/ZCode.app/Contents/Resources/config/provider/zcode-builtin.json' },
      /* 11-27 源码里有没写进 --help 的 --output-format text|json|stream-json; stream-json = 会话事件 + 收尾 result
       * (工具步骤 / 实际模型 / 会话 id / 用量都有), 解析见 streamParsers createZcodeStreamJsonParser */
      argsTemplate: ['--prompt', '{{prompt}}', '--output-format', 'stream-json', '{{permission}}'],
      streamFormat: 'zcode-stream-json',
      isolation: 'worktree',
      timeoutMs: NO_LIMIT,
    },
  },
  {
    /*
     * L-08 WorkBuddy (腾讯): App 里内置的 CodeBuddy CLI 依赖 asar 里的 dist, 单独跑不起来 (11-26 本机 2.176.0),
     * 所以用独立版 `@tencent-ai/codebuddy-code` (命令 codebuddy / cbc)。它跟 Claude Code 是同一套:
     * -p + --output-format stream-json (+ --verbose) / --model / --permission-mode / -c / -r —— 输出用 Claude 的解析器。
     * 登录 = 在控制台里跑一次 `codebuddy` 按提示登 (腾讯账号 / 企业微信), 用户自己登。
     */
    id: 'workbuddy',
    logo: 'workbuddy.png',
    homepage: 'https://www.codebuddy.ai/cli',
    install: { command: 'npm i -g @tencent-ai/codebuddy-code' },
    login: 'codebuddy',
    /* codebuddy --help (2.187.0) 列出的模型里挑常用的; 本机选过的排前面 */
    /* 兜底常用的; 实际清单由 codebuddy --help 列 (workbuddyModels.ts) —— 旧的 gpt-6-astra / gemini-3.5-flash CLI 不认, 去掉 */
    knownModels: ['default-model', 'deepseek-v4.1-flash', 'glm-5.3', 'kimi-k3-2', 'hy3'],
    def: {
      id: 'workbuddy',
      displayName: { en: 'WorkBuddy', zh: 'WorkBuddy' },
      description: {
        en: 'Delegate a self-contained coding task to WorkBuddy\'s CodeBuddy CLI on this machine (the user\'s own WorkBuddy / CodeBuddy sign-in).',
        zh: '把一份自包含的编码任务交给本机 WorkBuddy 的 CodeBuddy 命令行（用户自己的 WorkBuddy / CodeBuddy 登录）。',
      },
      command: 'codebuddy',
      detect: { args: ['--version'], installHint: { en: 'Install: npm i -g @tencent-ai/codebuddy-code, then run `codebuddy` once to sign in.', zh: '安装：npm i -g @tencent-ai/codebuddy-code，然后运行一次 `codebuddy` 登录。' } },
      hostPaths: ['~/.npm-global/bin/codebuddy', '/opt/homebrew/bin/codebuddy', '/usr/local/bin/codebuddy'],
      /* {{permission}} 跟 Claude Code 同一套 --permission-mode; -p 下要批的被拒、不卡 */
      argsTemplate: ['-p', '{{prompt}}', '--output-format', 'stream-json', '--verbose', '{{permission}}', '--model', '{{model}}'],
      streamFormat: 'claude-stream-json',
      isolation: 'worktree',
      timeoutMs: NO_LIMIT,
    },
  },
  {
    id: 'opencode',
    logo: 'opencode.png',
    homepage: 'https://opencode.ai',
    install: { command: 'npm i -g opencode-ai' },
    login: 'opencode auth login',
    def: {
      id: 'opencode',
      displayName: { en: 'OpenCode', zh: 'OpenCode' },
      description: {
        en: 'Delegate a self-contained coding task to the OpenCode CLI on this machine. model is provider/model.',
        zh: '把一份自包含的编码任务交给本机的 OpenCode CLI。model 写成 渠道/模型；不传用它自己的默认。',
      },
      command: 'opencode',
      detect: { args: ['--version'], installHint: { en: 'Install: npm i -g opencode-ai, then `opencode auth login`.', zh: '安装：npm i -g opencode-ai，然后 `opencode auth login` 添加渠道。' } },
      /* {{permission}} 默认不带 --auto: 它自己的权限规则照常生效, 要问的自动拒绝 (不卡); 全自动档才 --auto */
      argsTemplate: ['run', '--format', 'json', '{{permission}}', '-m', '{{model}}', '{{prompt}}'],
      streamFormat: 'opencode-json',
      isolation: 'worktree',
      timeoutMs: NO_LIMIT,
    },
  },
  {
    id: 'deepseek_harness',
    logo: 'deepseek-harness.svg',
    homepage: 'https://github.com/deepseek-ai',
    install: { command: 'npm i -g @deepseek-ai/dsh' },
    apiEnv: { base: 'DEEPSEEK_BASE_URL', key: 'DEEPSEEK_API_KEY' },
    modelViaPatch: true,
    knownModels: ['deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-flash'],
    def: {
      id: 'deepseek_harness',
      displayName: { en: 'DeepSeek Harness', zh: 'DeepSeek Harness' },
      description: {
        en: 'Delegate a self-contained task to DeepSeek Harness (dsh) running headless on this machine. It uses its own configured model.',
        zh: '把一份自包含的任务交给本机的 DeepSeek Harness（dsh）无界面执行。它用自己配置的模型，model 参数不起作用。',
      },
      command: 'dsh',
      detect: { args: ['--version'], installHint: { en: 'Install: npm i -g @deepseek-ai/dsh (needs Node.js 22.19+).', zh: '安装：npm i -g @deepseek-ai/dsh（需要 Node.js 22.19 以上）。' } },
      argsTemplate: ['--profile', 'headless', '{{prompt}}'],
      streamFormat: 'text',
      isolation: 'worktree',
      runtime: { node: '22.19' },
      timeoutMs: NO_LIMIT,
    },
  },
  {
    id: 'pi',
    logo: 'pi.svg',
    homepage: 'https://pi.dev',
    install: { command: 'npm i -g @earendil-works/pi-coding-agent' },
    login: 'pi auth login',
    def: {
      id: 'pi',
      displayName: { en: 'Pi', zh: 'Pi' },
      description: {
        en: 'Delegate a self-contained coding task to the Pi coding agent on this machine. model is provider/model from its models.json.',
        zh: '把一份自包含的编码任务交给本机的 Pi。model 写成 渠道/模型（它 models.json 里配的）；不传用它的默认。',
      },
      command: 'pi',
      detect: { args: ['--version'], installHint: { en: 'Install: npm i -g @earendil-works/pi-coding-agent.', zh: '安装：npm i -g @earendil-works/pi-coding-agent。' } },
      argsTemplate: ['--mode', 'json', '{{permission}}', '--model', '{{model}}', '{{prompt}}'],
      streamFormat: 'pi-json',
      isolation: 'worktree',
      timeoutMs: NO_LIMIT,
    },
  },
];

export const HUB_AGENT_IDS: ReadonlySet<string> = new Set(HUB_AGENTS.map((a) => a.id));

export function hubAgent(id: string): HubAgent | undefined {
  return HUB_AGENTS.find((a) => a.id === id);
}

/** 用户在 Hub 里对某个 Agent 的设置 (存 ~/.neox/agent-hub.json) */
export type HubAgentSettings = {
  /** 关掉 = 不登记成团队成员 (主 Agent 看不到它) */
  enabled?: boolean;
  /** 派活时默认用的模型 (调用方点名时以点名为准) */
  model?: string;
  /** Codex 的配置档 (~/.codex/<profile>.config.toml) */
  profile?: string;
  isolation?: 'worktree' | 'workspace';
  /** 第三方接口 (apiEnv 的 Agent): 地址 + 密钥, 派活时注入环境变量。密钥只存本机文件 (0600), 不回给界面 */
  apiBaseUrl?: string;
  apiKey?: string;
  /** 11-28 额度专用凭据 (和派活用的 Key 分开):
   *   zcode → GLM Coding Plan Key (Z.AI / BigModel); opencode → opencode.ai Console Cookie。
   *   只用于查额度, 不参与派活; 同样只存 0600 文件, 不回界面。 */
  quotaKey?: string;
  /** GLM Coding Plan 区域: global = Z.AI / cn = BigModel */
  quotaRegion?: 'global' | 'cn';
  /** 推理强度 (efforts 里的一个) */
  effort?: string;
  /**
   * 网络出口: system = 跟系统 / 继承 shell 的代理 (默认); direct = 直连 (清掉继承的代理变量); custom = 用 proxyUrl。
   * 不同 Agent 走不同出口 (用户 11-15: 不同的源走不同代理, 出口不出问题)
   */
  proxyMode?: 'system' | 'direct' | 'custom';
  /** http(s):// 或 socks5:// 地址, 可带账号密码 (只存本机 0600 文件, 界面只显示已设置) */
  proxyUrl?: string;
  /** 权限档 (V-24): 不设 = 跟会话的审批模式; 设了 = 这家单独用这一档 */
  permission?: PermissionTier;
  maxSessions?: number;
  /** F-07 期望出口国家 (两位国家码, 如 JP): 设了就每次派活前测这家的出口, 不是这个国家直接挡下 (比常用网络更严) */
  expectCountry?: string;
  /** L-04 锁定的出口 IP (精确到 IP, 最严): 设了就每次派活 / 启动前看这家出口 IP, 不是它直接挡 */
  lockIp?: string;
  /** G-04 每小时 / 每天最多派几次 (防风控): 到数直接挡下, 说清楚几点能再派; 不设 = 不限 */
  maxPerHour?: number;
  maxPerDay?: number;
  /** G-05 一次派活最多跑几分钟 (到点中止); 不设 = 默认 30 分钟 */
  timeoutMin?: number;
  /** 11-28 晚 Claude Code 额度现查 (学 Orca 读本机登录令牌问 Anthropic 用量接口): 默认关; 开了每次查之前先过网络闸 (claudeLiveUsage.ts) */
  liveQuota?: boolean;
};

const PROXY_VARS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'] as const;
const NO_PROXY_DEFAULT = 'localhost,127.0.0.1,::1';

/** 代理设置 → 环境变量。'' = 派活时从继承的环境里删掉这个变量 (launchEnv 认) */
export function proxyEnv(s: HubAgentSettings): Record<string, string> {
  if (s.proxyMode === 'direct') {
    return Object.fromEntries([...PROXY_VARS, 'NO_PROXY', 'no_proxy'].map((k) => [k, '']));
  }
  if (s.proxyMode === 'custom' && s.proxyUrl) {
    const env: Record<string, string> = {};
    for (const k of PROXY_VARS) env[k] = s.proxyUrl;
    env.NO_PROXY = NO_PROXY_DEFAULT;
    env.no_proxy = NO_PROXY_DEFAULT;
    /* Node 系 CLI (Pi / OpenCode / DSH) 的 fetch 默认不读代理变量; Node 22.21+ / 24 认这个开关 */
    env.NODE_USE_ENV_PROXY = '1';
    return env;
  }
  return {};
}

export function resolveHubDefinition(
  agent: HubAgent,
  s: HubAgentSettings = {},
  /** modelViaPatch 的 Agent: 把模型写成配置叠加层, 返回文件路径 (宿主负责落盘) */
  modelPatch?: (model: string) => string | undefined,
  permission?: readonly string[],
): PluginExternalAgentDefinition {
  const args: string[] = [];
  const model = s.model?.trim();
  const effort = agent.efforts?.includes(s.effort ?? '') ? s.effort : undefined;
  for (const a of agent.def.argsTemplate) {
    if (a === '{{prompt}}') {
      /* 跟在任务前面的选项: Codex 的推理强度、DSH 的模型叠加层 */
      /* agy 的 --effort 放最前面 (下面): 它的任务是 -p 的值, 插在 {{prompt}} 前会被当成任务 */
      if (effort && agent.effortVia !== 'flag') args.push('-c', `model_reasoning_effort="${effort}"`);
      const patch = agent.modelViaPatch && model ? modelPatch?.(model) : undefined;
      if (patch) args.push('--patch', patch);
      args.push(a);
      continue;
    }
    if (a === '{{permission}}') { args.push(...(permission ?? TIER_ARGS[agent.id]?.workspace ?? [])); continue; }
    if (a !== '{{profile}}') { args.push(a); continue; }
    const v = agent.supportsProfile ? s.profile?.trim() : '';
    if (v) args.push(v);
    else if (args[args.length - 1]?.startsWith('-')) args.pop();
  }
  if (effort && agent.effortVia === 'flag') args.unshift('--effort', effort);
  const env: Record<string, string> = {};
  if (agent.apiEnv && s.apiKey) {
    env[agent.apiEnv.key] = s.apiKey;
    if (s.apiBaseUrl) env[agent.apiEnv.base] = s.apiBaseUrl;
  }
  const hostEnv = { ...(agent.def.hostEnv ?? {}), ...proxyEnv(s), ...env };
  return {
    ...agent.def,
    argsTemplate: args,
    ...(model && !agent.modelViaPatch ? { defaultModel: model } : {}),
    ...(s.isolation ? { isolation: s.isolation } : {}),
    ...(Object.keys(hostEnv).length ? { hostEnv } : {}),
  };
}
