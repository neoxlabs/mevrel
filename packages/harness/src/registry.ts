/**
 * HarnessRegistry — 可替换 Agent Harness 注册与路由中心
 *
 * 解析优先级（从高到低）：
 *   1. 请求级显式指定：request.harnessId 或 request.metadata.harnessId
 *   2. 会话级绑定：bindSession(sessionId, harnessId)
 *   3. 动态解析器钩子：registerResolver(...)（如 @mevrel/orch 或遗留 ChatEngine）
 *   4. 全局默认配置：setDefaultHarness(id) 或环境变量 MEVREL_HARNESS / NEOX_AGENT_HARNESS
 *   5. 内置自研兜底：'mevrel'
 */
import type {
  AgentHarness,
  HarnessAvailability,
  HarnessDescriptor,
  HarnessResolveRequest,
  HarnessResolver,
} from './contract.js';

export const BUILTIN_HARNESS_ID = 'mevrel';

export interface HarnessRegistry {
  register(harness: AgentHarness): () => void;
  unregister(id: string): boolean;
  get(id: string): AgentHarness | undefined;
  has(id: string): boolean;
  list(): HarnessDescriptor[];
  detectAll(): Promise<Array<HarnessDescriptor & { availability: HarnessAvailability }>>;
  registerResolver(resolver: HarnessResolver): () => void;
  bindSession(sessionId: string, harnessId: string | null): void;
  getSessionBinding(sessionId: string): string | undefined;
  clearSessionBinding(sessionId: string): void;
  setDefaultHarness(id: string | null): void;
  getDefaultHarnessId(): string;
  resolve(sessionId: string, request?: HarnessResolveRequest | unknown): AgentHarness | null;
  reset(): void;
}

function normalizeId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readRequestedHarnessId(request: unknown): string | undefined {
  if (!request || typeof request !== 'object') return undefined;
  const req = request as HarnessResolveRequest;
  return normalizeId(req.harnessId) ?? normalizeId(req.metadata?.harnessId);
}

function readEnvDefaultHarness(): string | undefined {
  if (typeof process === 'undefined' || !process.env) return undefined;
  return normalizeId(process.env.MEVREL_HARNESS) ?? normalizeId(process.env.NEOX_AGENT_HARNESS);
}

export function createHarnessRegistry(): HarnessRegistry {
  const harnesses = new Map<string, AgentHarness>();
  const resolvers: HarnessResolver[] = [];
  const sessionBindings = new Map<string, string>();
  let configuredDefault: string | null = null;

  const toDescriptor = (h: AgentHarness): HarnessDescriptor => ({
    id: h.id,
    displayName: h.displayName,
    kind: h.kind,
    description: h.description,
    capabilities: { ...h.capabilities },
  });

  const getDefaultHarnessId = (): string => {
    return configuredDefault ?? readEnvDefaultHarness() ?? BUILTIN_HARNESS_ID;
  };

  return {
    register(harness: AgentHarness): () => void {
      const id = normalizeId(harness.id);
      if (!id) throw new Error('AgentHarness.id must be a non-empty string');
      harnesses.set(id, harness);
      return () => {
        if (harnesses.get(id) === harness) harnesses.delete(id);
      };
    },

    unregister(id: string): boolean {
      const key = normalizeId(id);
      return key ? harnesses.delete(key) : false;
    },

    get(id: string): AgentHarness | undefined {
      const key = normalizeId(id);
      return key ? harnesses.get(key) : undefined;
    },

    has(id: string): boolean {
      const key = normalizeId(id);
      return key ? harnesses.has(key) : false;
    },

    list(): HarnessDescriptor[] {
      return [...harnesses.values()].map(toDescriptor);
    },

    async detectAll(): Promise<Array<HarnessDescriptor & { availability: HarnessAvailability }>> {
      const entries = [...harnesses.values()];
      return Promise.all(
        entries.map(async (h) => {
          let availability: HarnessAvailability;
          if (!h.detect) {
            availability = { available: h.kind === 'builtin' };
          } else {
            try {
              availability = await h.detect();
            } catch (err: unknown) {
              availability = {
                available: false,
                reason: err instanceof Error ? err.message : String(err),
              };
            }
          }
          return { ...toDescriptor(h), availability };
        }),
      );
    },

    registerResolver(resolver: HarnessResolver): () => void {
      resolvers.push(resolver);
      return () => {
        const idx = resolvers.indexOf(resolver);
        if (idx >= 0) resolvers.splice(idx, 1);
      };
    },

    bindSession(sessionId: string, harnessId: string | null): void {
      if (!sessionId) return;
      const key = normalizeId(harnessId);
      if (!key) {
        sessionBindings.delete(sessionId);
      } else {
        sessionBindings.set(sessionId, key);
      }
    },

    getSessionBinding(sessionId: string): string | undefined {
      return sessionBindings.get(sessionId);
    },

    clearSessionBinding(sessionId: string): void {
      sessionBindings.delete(sessionId);
    },

    setDefaultHarness(id: string | null): void {
      configuredDefault = normalizeId(id) ?? null;
    },

    getDefaultHarnessId,

    resolve(sessionId: string, request?: HarnessResolveRequest | unknown): AgentHarness | null {
      // 1. Explicit per-request override
      const reqId = readRequestedHarnessId(request);
      if (reqId) {
        const found = harnesses.get(reqId);
        if (found) return found;
      }

      // 2. Session-level binding
      const boundId = sessionBindings.get(sessionId);
      if (boundId) {
        const found = harnesses.get(boundId);
        if (found) return found;
      }

      // 3. Dynamic resolvers (e.g. @mevrel/orch bindings / legacy ChatEngine)
      for (const resolver of resolvers) {
        try {
          const hit = resolver(sessionId, request);
          if (!hit) continue;
          if (typeof hit === 'string') {
            const found = harnesses.get(normalizeId(hit) ?? '');
            if (found) return found;
          } else {
            return hit;
          }
        } catch {
          // A faulty external resolver must never break built-in harness resolution
        }
      }

      // 4. Configured / env default harness
      const defaultId = getDefaultHarnessId();
      const configured = harnesses.get(defaultId);
      if (configured) return configured;

      // 5. Fallback to built-in Mevrel harness if registered
      return harnesses.get(BUILTIN_HARNESS_ID) ?? null;
    },

    reset(): void {
      harnesses.clear();
      resolvers.length = 0;
      sessionBindings.clear();
      configuredDefault = null;
    },
  };
}

export const defaultHarnessRegistry: HarnessRegistry = createHarnessRegistry();
