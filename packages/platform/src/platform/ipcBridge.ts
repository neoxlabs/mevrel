
/**
 * handler 的统一形状 —— 跟 ipcMain.handle 的回调对齐。
 *
 * event 用 `any` 而不是 `unknown`: 现有 handler 大量把它当 IpcMainInvokeEvent 用
 * (取 sender 解析 workspace scope 等), 收成 unknown 会让 65 个文件全报类型错,
 * 而那不是真问题 —— 桥只是换了调用入口, 没改变 handler 看到的东西。
 * 非 Electron 宿主传 undefined 进去, 那些依赖 event 的分支自己会走兜底
 * (它们本来就要处理"拿不到 sender"的情况, 见 scopeResolvers 的注释)。
 */
export type BridgeHandler = (event: any, ...args: any[]) => any;

const GLOBAL_KEY = '__neoxIpcBridgeRoutes__';
const g = globalThis as unknown as Record<string, Map<string, BridgeHandler> | undefined>;
const routes: Map<string, BridgeHandler> = g[GLOBAL_KEY] ?? (g[GLOBAL_KEY] = new Map());

/**
 * 记一条路由。由 registerIpc (下面那个包装) 自动调用, 业务代码不用直接碰。
 *
 * 重复注册直接覆盖并告警 —— 两个地方抢同一个 channel 是真 bug,
 * 静默覆盖的话表现为"某个功能偶尔走错分支", 极难查。
 */
export function registerBridgeRoute(channel: string, fn: BridgeHandler): void {
  if (routes.has(channel)) {
    console.warn(`[ipcBridge] channel 重复注册, 后者覆盖前者: ${channel}`);
  }
  routes.set(channel, fn);
}

/**
 * 取出某条路由的 handler 本身。
 *
 * 给需要**自己传 event** 的调用方用 —— 主要是测试: 有些 handler 靠 event.sender
 * 反查窗口 scope, 而 invokeBridge 按非 Electron 宿主的语义固定传 undefined。
 * 业务代码一律走 invokeBridge, 别用这个绕过去。
 */
export function getBridgeRoute(channel: string): BridgeHandler | undefined {
  return routes.get(channel);
}

export function hasBridgeRoute(channel: string): boolean {
  return routes.has(channel);
}

/** 给后端做诊断/自检用 —— 知道桥上到底有哪些 channel。 */
export function bridgeChannels(): string[] {
  return [...routes.keys()].sort();
}

/**
 * 调一条路由。找不到时抛一个**说清楚是什么情况**的错 ——
 * 这类错最容易被当成"功能坏了", 其实是"这个宿主没注册那个 handler"。
 */
export async function invokeBridge(channel: string, args: unknown[]): Promise<unknown> {
  const fn = routes.get(channel);
  if (!fn) {
    throw new Error(
      `[ipcBridge] 没有注册 channel: ${channel} —— `
      + `要么这个 handler 依赖 Electron 没在当前宿主注册, 要么 preload 和 handler 对不上名。`,
    );
  }
  return fn(undefined, ...args);
}
