/**
 * Orch 的唯一接入点 (桌面端): 尝试加载 @mevrel/orch, 没有就什么都不做。
 *
 *   · 包名用变量做动态 import —— 打包器不会去解析、也不会把它打进 bundle;
 *     纯净版删掉 packages/orch 之后这里照样能编译, 运行时 import 失败即跳过。
 *   · Agent 线程: 把「会话 → 外部引擎」的解析器报给 core (registerChatEngineResolver)。
 *   · 主进程:     注册 orch:* IPC (渲染层查 Agent、绑定会话、设置) + 终端启动器 (卡片里的原生 CLI)。
 * ~/.neox/orch/ 下的 sessions.json (绑定) 和 settings.json (设置) 是两个线程之间唯一的共享状态。
 */
import { registerChatEngineResolver } from '@mevrel/core';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { loadConfig } from '@mevrel/platform/utils/config.js';
import { registerTerminalLauncher } from '../ipc/terminalHandlers.js';
import { CONFIG_DIR_ENV, defaultConfigDir, preferredAccount, vendorOfAgentId } from '../../../director/vendors.js';
import { netEnv } from '../../../agentHub/accountNet.js';

const ORCH_PKG = '@mevrel/orch';

export function isOrchEnabled(): boolean {
  if (process.env.NEOX_ORCH === '0') return false;
  if (process.env.NEOX_ORCH === '1') return true;
  try {
    return loadConfig()?.experimental?.orchEnabled === true;
  } catch {
    return false;
  }
}

async function loadOrch(): Promise<any | null> {
  if (!isOrchEnabled()) return null;
  try {
    return await import(/* @vite-ignore */ ORCH_PKG as string);
  } catch (err: any) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' && err?.code !== 'MODULE_NOT_FOUND') console.warn('[orch] 加载失败:', err?.message ?? err);
    return null;
  }
}

const bindingsFile = () => neoxHome('orch', 'sessions.json');
const settingsFile = () => neoxHome('orch', 'settings.json');

/** 开发用: 环境变量里额外的 codex -c (例: NEOX_ORCH_CODEX_CONFIG='model_provider="relay-h"'), 排在设置页的后面 */
const envCodexOverrides = (): string[] => (process.env.NEOX_ORCH_CODEX_CONFIG ?? '').split(/\s+(?=[\w.]+=)/).map((s) => s.trim()).filter(Boolean);

function stores(orch: any) {
  const bindings = orch.createFileBindingStore(bindingsFile());
  const settings = orch.createSettingsStore(settingsFile());
  const codexOverrides = (): string[] => {
    const s = settings.get();
    const fromSettings: string[] = orch.codexOverridesFrom(s);
    /* 设置页选了服务商就以它为准; 没选才用环境变量里的 (开发用) */
    return s.codexProvider ? fromSettings : [...envCodexOverrides(), ...fromSettings];
  };
  return { bindings, settings, codexOverrides, accounts: orchAccounts() };
}

/**
 * 12-16 Orch 的多账号: 新会话钉 Agent Hub 里的默认账号 (★), 起进程带这个账号的配置目录 + 出口。
 * 账号表 / 出口都是本机文件, Agent 线程和主进程各读各的, 结果一致。
 */
function orchAccounts() {
  return {
    pick: (agent: string): string | undefined => {
      const vendor = vendorOfAgentId(agent);
      return vendor && CONFIG_DIR_ENV[vendor] ? preferredAccount(vendor).configDir : undefined;
    },
    env: (agent: string, configDir: string | undefined): Record<string, string> => {
      const vendor = vendorOfAgentId(agent);
      const key = vendor ? CONFIG_DIR_ENV[vendor] : undefined;
      if (!vendor || !key) return {};
      /* 没钉账号的老会话 = CLI 默认目录那个号 (不是 ★ 默认账号, 线程在默认目录里) */
      const dir = configDir ?? defaultConfigDir(vendor);
      return { ...(configDir ? { [key]: configDir } : {}), ...netEnv(agent, dir) };
    },
  };
}

let workerDone: Promise<boolean> | null = null;
export function registerOrchEngines(): Promise<boolean> {
  if (!workerDone) {
    workerDone = loadOrch().then((orch) => {
      if (!orch) return false;
      const { bindings, settings, codexOverrides, accounts } = stores(orch);
      /* 按家给权限档 (Claude Code 单独一档, 默认完全放开); 老版本包没有 permissionFor 就退回统一一档 */
      const r = orch.createOrchResolver({
        bindings,
        accounts,
        codexConfigOverrides: codexOverrides,
        permission: () => settings.get().permission,
        permissionFor: orch.permissionFor ? (agent: string) => orch.permissionFor(settings.get(), agent) : undefined,
      });
      registerChatEngineResolver((sid, req) => {
        const e = r.resolve(sid, req);
        if (process.env.NEOX_ORCH_DEBUG === '1') console.log(`[orch] resolve ${sid.slice(0, 24)} → ${e?.id ?? '无'} (${bindingsFile()})`);
        return e;
      });
      /* 预热 / 会话删了关后台进程 (老版本包没有这个函数就跳过) */
      orch.startOrchWorkerLoop?.(bindings, r);
      console.log('[orch] 外部引擎已接入');
      return true;
    });
  }
  return workerDone;
}

let mainDone: Promise<boolean> | null = null;
export function registerOrchMainIpc(ipcMain: { handle: (ch: string, fn: (...a: any[]) => unknown) => void }): Promise<boolean> {
  if (!mainDone) {
    mainDone = loadOrch().then((orch) => {
      if (!orch) return false;
      const { bindings, settings, codexOverrides, accounts } = stores(orch);
      /* 卡片里「终端」/ 右卡进程: 终端直接跑 `codex resume <线程>` (不起 shell), 见 terminalHandlers 启动器 */
      registerTerminalLauncher('orch', (sessionId) => orch.orchTerminalLaunch(bindings, sessionId, codexOverrides(), {
        permission: orch.permissionFor ? (agent: string) => orch.permissionFor(settings.get(), agent) : undefined,
        accounts,
      }));
      /* 「安装 / 登录」快捷通道: 终端里跑官方命令 (arg = install:codex / login:claude_code) */
      if (orch.setupLaunch) registerTerminalLauncher('orch-setup', (arg) => orch.setupLaunch(arg));
      orch.registerOrchIpc(ipcMain, { bindings, settings, showAll: process.env.NEOX_ORCH_ALL === '1', codexConfigOverrides: codexOverrides, accounts });
      return true;
    });
  }
  return mainDone;
}
