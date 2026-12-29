/**
 * C-22 CLI 新版: 严格被动模式 —— 不在打开 Agent Hub 时自动向 npm 发起联网更新检查，
 * 避免主动干预用户本机 CLI 环境或产生非预期的外网请求；仅当用户显式调用 refreshCliUpdates() 时才按需检查。
 */
import React from 'react';

export type CliUpdate = { current: string; latest: string; pkg: string; command: string };
type Api = { agentHubUpdates?: () => Promise<Record<string, CliUpdate>> };

let cache: Record<string, CliUpdate> | null = null;
let inflight: Promise<Record<string, CliUpdate>> | null = null;
const subs = new Set<(v: Record<string, CliUpdate>) => void>();

function fetchOnce(): void {
  if (inflight) return;
  const api = (window as unknown as { neox?: Api }).neox;
  inflight = (api?.agentHubUpdates?.() ?? Promise.resolve({})).catch(() => ({})).then((v) => { cache = v ?? {}; subs.forEach((f) => f(cache!)); return cache!; });
}

export function useCliUpdates(): Record<string, CliUpdate> {
  const [v, setV] = React.useState<Record<string, CliUpdate>>(cache ?? {});
  React.useEffect(() => {
    subs.add(setV);
    return () => { subs.delete(setV); };
  }, []);
  return v;
}

/** 仅在用户显式点击检查/升级后才手动拉取一次 */
export function refreshCliUpdates(): void { cache = null; inflight = null; fetchOnce(); }
