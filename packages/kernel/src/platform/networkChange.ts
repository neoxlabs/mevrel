
import * as os from 'node:os';

const POLL_MS = 2_000;
/** 网卡刚起来时 DHCP / 代理客户端还在收尾, 给一点时间再通知 */
const SETTLE_MS = 1_500;

type Listener = (info: NetworkChangeInfo) => void;

export interface NetworkChangeInfo {
  /** 第几次变化 (单调递增) */
  generation: number;
  at: number;
  /** 变化后有没有可用的非回环地址 —— false 基本就是断网 */
  online: boolean;
}

let timer: ReturnType<typeof setInterval> | null = null;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let lastFingerprint: string | null = null;
let generation = 0;
let lastChangeAt = 0;
const listeners = new Set<Listener>();

function fingerprint(): string {
  let ifs: ReturnType<typeof os.networkInterfaces>;
  try { ifs = os.networkInterfaces(); } catch { return lastFingerprint ?? ''; }
  const parts: string[] = [];
  for (const [name, addrs] of Object.entries(ifs)) {
    for (const a of addrs ?? []) {
      if (a.internal) continue;
      /* IPv6 链路本地地址随便抖, 不代表能不能上网 */
      if (a.family === 'IPv6' && /^fe80:/i.test(a.address)) continue;
      parts.push(`${name}|${a.address}`);
    }
  }
  return parts.sort().join(',');
}

/** 当前有没有非回环的地址 (粗判在线; 不发包) */
export function hasNetworkAddress(): boolean {
  return fingerprint() !== '';
}

function emit(): void {
  generation++;
  lastChangeAt = Date.now();
  const info: NetworkChangeInfo = { generation, at: lastChangeAt, online: lastFingerprint !== '' };
  for (const fn of [...listeners]) {
    try { fn(info); } catch { /* 单个订阅者出错不影响其他 */ }
  }
}

function tick(): void {
  const fp = fingerprint();
  if (lastFingerprint === null) { lastFingerprint = fp; return; }
  if (fp === lastFingerprint) return;
  lastFingerprint = fp;
  /* 连着变好几下 (切 Wi-Fi 时先掉再上) 只通知最后一次 */
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = setTimeout(() => { settleTimer = null; emit(); }, SETTLE_MS);
  settleTimer.unref?.();
}

/** 幂等。轮询定时器 unref, 不挡进程退出。 */
export function startNetworkChangeWatch(): void {
  if (timer) return;
  lastFingerprint = fingerprint();
  timer = setInterval(tick, POLL_MS);
  timer.unref?.();
}

export function stopNetworkChangeWatch(): void {
  if (timer) { clearInterval(timer); timer = null; }
  if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
}

/** 订阅网络变化; 返回退订。订阅即确保在看。 */
export function onNetworkChange(fn: Listener): () => void {
  startNetworkChangeWatch();
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** 外部确知网络变了 (系统唤醒 / 渲染进程 online 事件) 时手动通知 */
export function noteNetworkChange(): void {
  lastFingerprint = fingerprint();
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = setTimeout(() => { settleTimer = null; emit(); }, SETTLE_MS);
  settleTimer.unref?.();
}

export function networkGeneration(): number {
  return generation;
}

export function lastNetworkChangeAt(): number {
  return lastChangeAt;
}

/**
 * 睡 ms, 但网络一变 (且变完是在线的) 就提前醒 —— 给重试退避用。
 * signal 中止同样提前醒 (调用方自己看 signal)。
 */
export function sleepUntilNetworkChange(ms: number, signal?: AbortSignal, errorText?: string): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) { resolve(); return; }
    let done = false;
    let portTimer: ReturnType<typeof setInterval> | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(t);
      if (portTimer) clearInterval(portTimer);
      off();
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const t = setTimeout(finish, ms);
    const off = onNetworkChange((info) => { if (info.online) finish(); });
    signal?.addEventListener('abort', finish, { once: true });
    const lp = loopbackRefusedPort(errorText);
    if (lp) {
      portTimer = setInterval(() => {
        void probePort(lp.host, lp.port).then((ok) => { if (ok) finish(); });
      }, 2_000);
      portTimer.unref?.();
    }
  });
}

/** 错误原文里的「本机端口拒连」 → host/port; 别的错误返回 null */
export function loopbackRefusedPort(text?: string | null): { host: string; port: number } | null {
  const m = /ECONNREFUSED\s+(127\.\d+\.\d+\.\d+|localhost|\[?::1\]?):(\d{1,5})/i.exec(String(text ?? ''));
  if (!m) return null;
  const port = Number(m[2]);
  return port > 0 && port < 65536 ? { host: m[1].replace(/^\[|\]$/g, ''), port } : null;
}

function probePort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    import('node:net').then((net) => {
      const s = net.connect({ host, port });
      const done = (ok: boolean) => { s.destroy(); resolve(ok); };
      s.setTimeout(1_000, () => done(false));
      s.once('connect', () => done(true));
      s.once('error', () => done(false));
    }).catch(() => resolve(false));
  });
}

/** 仅测试用 */
export function __emitNetworkChangeForTests(online = true): void {
  lastFingerprint = online ? (lastFingerprint || 'test') : '';
  emit();
}
