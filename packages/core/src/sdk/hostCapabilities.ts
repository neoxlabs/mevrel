
/** worker 能反向调用的宿主能力 —— 签名就是契约, 两侧共用这一份类型。 */
export interface HostCapabilityMap {
  /** IDE 实时诊断 (Monaco getModelMarkers) —— read_lints 用。 */
  diagnostics: (options: { paths?: string[]; limit?: number }) => Promise<unknown>;
  /** 在宿主的终端面板里执行 —— terminal_execute 那一类用。 */
  terminal: (options: unknown) => Promise<unknown>;
  /**
   * HTML → PDF (Chromium printToPDF) —— word → PDF / 调研报告导出用。
   * neox-core 对 electron 零依赖, 而 printToPDF 只有主进程有, 所以必须走这条反向 RPC。
   */
  htmlToPdf: (options: unknown) => Promise<unknown>;
  dailyLoginsChoice: () => Promise<boolean>;
  callUser: (req: import('../tools/callTools.js').CallUserRequest) => Promise<import('../tools/callTools.js').CallUserResult>;
  phoneExec: (req: import('../tools/phoneTools.js').PhoneExecRequest) => Promise<import('../tools/phoneTools.js').PhoneExecResult>;
  pilotReport: (req: import('../tools/reportTools.js').ReportRequest) => Promise<import('../tools/reportTools.js').ReportResult>;
  cloudAuth: () => Promise<{ apiBase: string; token: string } | null>;
  gatewayTranscribe: (req: { audioBase64: string; format: string; model?: string }) => Promise<{
    text: string;
    duration: number | null;
    segments: Array<{ start: number; end: number; speaker?: number; text: string }>;
  }>;
  pdfRenderPages: (req: { path: string; startPage?: number; maxPages?: number }) => Promise<{
    totalPages: number;
    pages: Array<{ page: number; text: string; png?: string }>;
  }>;
}

export type HostCapabilityName = keyof HostCapabilityMap;

/** worker → 主线程 的请求。 */
export interface HostCallMessage {
  type: 'host-call';
  reqId: number;
  capability: HostCapabilityName;
  args: unknown[];
}

/** 主线程 → worker 的应答。 */
export interface HostResultMessage {
  type: 'host-result';
  reqId: number;
  ok: boolean;
  value?: unknown;
  error?: string;
}

/** 宿主没实现某个能力时 worker 侧收到的错误前缀 —— 调用方据此区分"没接线"和"跑失败了"。 */
export const HOST_CAPABILITY_UNAVAILABLE = 'host capability unavailable';

/**
 * 宿主侧注册表。
 *
 *   桌面端在 AgentBridge 构造时调一次, 把它已经有的 requestEditorDiagnostics /
 *   requestTerminalExecution 挂进来。CLI 宿主没有渲染进程, 不注册 —— worker 那边
 *   照旧拿不到能力, 工具如实说"不可用", 行为跟今天一致 (不会因为这条通道而变坏)。
 */
let hostCapabilities: Partial<HostCapabilityMap> = {};

export function setHostCapabilities(caps: Partial<HostCapabilityMap>): void {
  hostCapabilities = { ...hostCapabilities, ...caps };
}

export function getHostCapability<K extends HostCapabilityName>(
  name: K,
): HostCapabilityMap[K] | undefined {
  return hostCapabilities[name] as HostCapabilityMap[K] | undefined;
}

/** 测试用 —— 清空注册表, 免得用例之间互相污染。 */
export function resetHostCapabilities(): void {
  hostCapabilities = {};
  workerHostCaller = null;
}

/* worker 侧的反向调用 (runtimeWorkerEntry 起来后装上)。给不走 setXxxExecutor 的调用方用 ——
 * 比如注册点 (apps/desktop 的 runtimeWorkerEntry) 给模式模块接云端登录态。 */
type HostCaller = (capability: HostCapabilityName, ...args: unknown[]) => Promise<unknown>;
let workerHostCaller: HostCaller | null = null;

export function setWorkerHostCaller(caller: HostCaller | null): void {
  workerHostCaller = caller;
}

/**
 * 调一个宿主能力: 在 worker 里走反向 RPC, 在宿主进程内 (runtime 直跑) 直接调注册表。
 * 都没有 → 抛 HOST_CAPABILITY_UNAVAILABLE。
 */
export async function callHostCapability<K extends HostCapabilityName>(
  name: K, ...args: Parameters<HostCapabilityMap[K]>
): Promise<Awaited<ReturnType<HostCapabilityMap[K]>>> {
  if (workerHostCaller) return (await workerHostCaller(name, ...args)) as Awaited<ReturnType<HostCapabilityMap[K]>>;
  const fn = hostCapabilities[name] as ((...a: unknown[]) => Promise<unknown>) | undefined;
  if (typeof fn !== 'function') throw new Error(`${HOST_CAPABILITY_UNAVAILABLE}: ${name}`);
  return (await fn(...args)) as Awaited<ReturnType<HostCapabilityMap[K]>>;
}
