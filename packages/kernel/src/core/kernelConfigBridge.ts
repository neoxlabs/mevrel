
/** kernel 关心的配置子集 (NeoxConfig 的结构超集即可赋值进来)。 */
export interface KernelConfigView {
  experimental?: {
    enableFGTS?: boolean;
    guardrailsCompatMode?: boolean;
  };
  /** UI 语言 ('en' / 'zh') — 回执里「验证：…」一行跟它走 (code:VERIFY-15) */
  language?: string;
  /** profileId → 禁用工具名列表 */
  toolsetOverrides?: Record<string, string[]>;
  /** modelKey(小写) → 禁用工具名列表 */
  toolsetOverridesByModel?: Record<string, string[]>;
  modelProfileOverrides?: Record<string, Record<string, unknown>>;
  agentRuntime?: {
    approvalCache?: { enabled?: boolean };
    /** 来源闸 (core/trust): 读过外部内容后外发 / 破坏类动作一律问。缺省 true; false = 用户明确关掉。 */
    injectionGuard?: boolean;
  };
}

let _provider: (() => KernelConfigView) | null = null;

/** core 侧 boot 注入真实 config 读取器(utils/config 自注册)。传 null 可解绑(测试用)。 */
export function setKernelConfigProvider(fn: (() => KernelConfigView) | null): void {
  _provider = fn;
}

/** 读当前 kernel 配置视图; 无 provider(纯 kernel)时返回空对象 → 调用方各自 graceful 降级。 */
export function getKernelConfig(): KernelConfigView {
  if (!_provider) return {};
  try {
    return _provider() || {};
  } catch {
    return {};
  }
}
