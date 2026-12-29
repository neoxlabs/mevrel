import https from 'node:https';
import { HttpsProxyAgent } from 'https-proxy-agent';

const AGENT_OPTS = { keepAlive: true, timeout: 60_000 } as const;

let directAgent: https.Agent | null = null;
const tunnelAgents = new Map<string, HttpsProxyAgent<string>>();

function getDirectAgent(): https.Agent {
  if (!directAgent) directAgent = new https.Agent({ ...AGENT_OPTS });
  return directAgent;
}

function getTunnelAgent(proxy: string): HttpsProxyAgent<string> {
  let a = tunnelAgents.get(proxy);
  if (!a) {
    a = new HttpsProxyAgent(proxy, { ...AGENT_OPTS });
    tunnelAgents.set(proxy, a);
  }
  return a;
}

/** NO_PROXY 判定 (跟 curl / proxy-from-env 同一套: `*` 全部直连; 条目按域名后缀匹配, 可带端口) */
export function isNoProxyHost(hostname: string, port: number, noProxy: string | undefined): boolean {
  const list = (noProxy ?? '').split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (list.length === 0) return false;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  for (const raw of list) {
    if (raw === '*') return true;
    const m = raw.match(/^(.*?)(?::(\d+))?$/);
    const entry = (m?.[1] ?? raw).replace(/^\*?\./, '').replace(/^\[|\]$/g, '');
    const entryPort = m?.[2] ? Number(m[2]) : null;
    if (entryPort !== null && entryPort !== port) continue;
    if (host === entry || host.endsWith(`.${entry}`)) return true;
  }
  return false;
}

/** 这个 https 地址按当前环境变量该走哪个代理; null = 直连; 'unsupported' = 有代理但不是 http(s) 的 (如 socks) */
export function envProxyForHttps(target: URL, env: NodeJS.ProcessEnv = process.env): string | null | 'unsupported' {
  const port = Number(target.port) || 443;
  if (isNoProxyHost(target.hostname, port, env.NO_PROXY ?? env.no_proxy)) return null;
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy || '';
  if (!proxy) return null;
  return /^https?:\/\//i.test(proxy) ? proxy : 'unsupported';
}

type AxiosLikeConfig = { baseURL?: string; url?: string; httpsAgent?: unknown; proxy?: unknown };

/** axios 请求拦截器本体 —— 每次请求现读环境变量 (系统代理开关 / 切换后 systemProxy 会改 env) */
export function applyModelTransport<T extends AxiosLikeConfig>(cfg: T): T {
  if (process.env.NEOX_MODEL_KEEPALIVE === '0') return cfg;
  if (cfg.httpsAgent !== undefined || cfg.proxy !== undefined) return cfg;
  const raw = cfg.url && /^[a-z]+:\/\//i.test(cfg.url) ? cfg.url : cfg.baseURL;
  if (!raw) return cfg;
  let target: URL;
  try { target = new URL(raw); } catch { return cfg; }
  if (target.protocol !== 'https:') return cfg;
  const proxy = envProxyForHttps(target);
  if (proxy === 'unsupported') return cfg;
  if (proxy) {
    cfg.httpsAgent = getTunnelAgent(proxy);
    cfg.proxy = false;
  } else {
    cfg.httpsAgent = getDirectAgent();
  }
  return cfg;
}

/** 给模型客户端挂上连接复用 (各 provider 的 axios.create 之后调一次) */
export function useModelTransport(client: { interceptors?: { request?: { use: (fn: (cfg: any) => any) => unknown } } }): void {
  try {
    client.interceptors?.request?.use((cfg: AxiosLikeConfig) => applyModelTransport(cfg));
  } catch { /* 拿不到拦截器就保持原样 */ }
}
