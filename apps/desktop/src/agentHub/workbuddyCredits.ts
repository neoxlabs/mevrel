import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

export type WorkbuddyCreditGroup = {
  kind: string;
  name: string;
  total: number;
  used: number;
  remaining: number;
  /** 这个包什么时候过期 / 这一周期什么时候结束 (有就给; 界面积分包条写「12/1 过期」) */
  expiresAt?: number;
};
export type WorkbuddyCredits =
  | {
      ok: true;
      /** 账户总积分 (所有包加起来的周期总量) */
      total: number;
      used: number;
      remaining: number;
      groups: WorkbuddyCreditGroup[];
      /** 客户端显示的套餐名 (体验版 / Pro …), 没有就 null */
      plan: string | null;
      isPaid: boolean;
      at: number;
    }
  | { ok: false; error: string; at: number };

const PROTOCOL = 1;
const MAX_FRAME = 1 << 20;
const GROUP_NAMES: Record<string, string> = {
  plan_base: '套餐基础积分',
  plan_bonus: '套餐赠送积分',
  addon: '购买积分',
  benefit: '平台奖励积分',
};

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
/** 保留两位, 免得 493.08000002 这种浮点噪声出现在界面上 */
const round2 = (n: number) => Math.round(n * 100) / 100;

/** 客户端的配置目录 (skill 用同一个规则: WORKBUDDY_CONFIG_DIR 优先) */
export function workbuddyConfigDir(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return env.WORKBUDDY_CONFIG_DIR?.trim() || path.join(home, '.workbuddy');
}

function readEndpoint(home?: string, env?: NodeJS.ProcessEnv): { endpoint: string; ticket: string } | null {
  const file = path.join(workbuddyConfigDir(home, env), 'wbipc', 'endpoint.json');
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const endpoint = typeof j?.endpoint === 'string' ? j.endpoint.trim() : '';
    const ticket = typeof j?.ticket === 'string' ? j.ticket.trim() : '';
    return endpoint && ticket ? { endpoint, ticket } : null;
  } catch {
    return null;
  }
}

const b64url = (b: Buffer) => b.toString('base64url');
const ticketId = (ticket: string) => crypto.createHash('sha256').update(ticket, 'utf8').digest('hex').slice(0, 16);
/** 长度前缀拼接 (跟宿主逐字节一致; 直接 join 会让 a|bc / ab|c 撞成同一份 transcript) */
function transcript(role: 'server' | 'client', endpoint: string, clientNonce: string, serverNonce: string): Buffer {
  const parts = [role === 'server' ? 'wbipc-s' : 'wbipc-c', String(PROTOCOL), endpoint, clientNonce, serverNonce];
  return Buffer.concat(parts.flatMap((p) => {
    const b = Buffer.from(p, 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(b.length);
    return [len, b];
  }));
}
const proof = (ticket: string, role: 'server' | 'client', endpoint: string, cn: string, sn: string) =>
  crypto.createHmac('sha256', Buffer.from(ticket, 'utf8')).update(transcript(role, endpoint, cn, sn)).digest('base64url');

type Frame = Record<string, unknown>;

/**
 * 连一次宿主, 做握手 → 取 wb.request 管道 → 调一次 http.fetch。
 * 只支持 Unix domain socket (macOS / Linux); Windows 上是命名管道, 这里不做。
 */
async function ipcFetch(
  ep: { endpoint: string; ticket: string },
  pathOnly: string,
  body: unknown,
  timeoutMs: number,
): Promise<{ status: number; json: unknown }> {
  const sock = net.createConnection(ep.endpoint);
  sock.setEncoding('utf8');
  let buf = '';
  const waiters = new Map<number | 'frame', { res: (v: any) => void; rej: (e: Error) => void }>();
  let nextId = 1;
  let dead: Error | null = null;

  const onData = (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      let f: Frame;
      try { f = JSON.parse(line); } catch { continue; }
      const id = typeof f.id === 'number' ? f.id : null;
      const w = id !== null ? waiters.get(id) : waiters.get('frame');
      if (!w) continue;
      if (id !== null) waiters.delete(id); else waiters.delete('frame');
      if (f.error) w.rej(new Error(typeof (f.error as any)?.message === 'string' ? (f.error as any).message : JSON.stringify(f.error)));
      else w.res(id !== null ? f.result : f);
    }
  };
  sock.on('data', onData);
  sock.on('error', (e) => { dead = e; });
  sock.on('close', () => { dead ??= new Error('WorkBuddy 关掉了连接'); });

  const nextFrame = (ms: number) => new Promise<Frame>((res, rej) => {
    waiters.set('frame', { res, rej });
    const t = setTimeout(() => { if (waiters.delete('frame')) rej(new Error('WorkBuddy 握手超时')); }, ms);
    t.unref?.();
  });
  const rpc = (method: string, params: unknown, ms: number, mode?: 'call') => new Promise<any>((res, rej) => {
    if (dead) return rej(dead);
    const id = nextId++;
    waiters.set(id, { res, rej });
    const t = setTimeout(() => { if (waiters.delete(id)) rej(new Error('WorkBuddy 没回话')); }, ms);
    t.unref?.();
    sock.write(JSON.stringify({ jsonrpc: '2.0', id, method, params, ...(mode ? { mode } : {}) }) + '\n');
  });

  try {
    await new Promise<void>((res, rej) => {
      sock.once('connect', () => res());
      sock.once('error', rej);
    });
    const cn = b64url(crypto.randomBytes(16));
    sock.write(JSON.stringify({
      type: 'session_hello', protocol_min: PROTOCOL, protocol_max: PROTOCOL,
      client_nonce: cn, ticket_id: ticketId(ep.ticket),
      client: { kind: 'skill', id: 'neox-agent-hub', version: '1' },
    }) + '\n');
    const challenge = await nextFrame(timeoutMs);
    if (challenge.type === 'session_hello_error') throw new Error('WorkBuddy 拒绝了本机连接');
    if (challenge.type !== 'session_challenge') throw new Error('WorkBuddy IPC 应答不对');
    const sn = typeof challenge.server_nonce === 'string' ? challenge.server_nonce : '';
    const got = typeof challenge.server_proof === 'string' ? challenge.server_proof : '';
    const want = proof(ep.ticket, 'server', ep.endpoint, cn, sn);
    /* 对端证明不了自己 = 端点可能被抢占, 硬失败 (跟客户端一样不降级) */
    if (!sn || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
      throw new Error('WorkBuddy IPC 端点身份不对');
    }
    sock.write(JSON.stringify({ type: 'session_prove', client_proof: proof(ep.ticket, 'client', ep.endpoint, cn, sn) }) + '\n');
    const ack = await nextFrame(timeoutMs);
    if (ack.type !== 'session_hello_ack') throw new Error('WorkBuddy IPC 握手没通过');

    const pipe = await rpc('broker/GetPipe', { pipe: 'wb.request' }, timeoutMs);
    const channel = typeof pipe?.channel === 'string' ? pipe.channel : '';
    if (!channel) throw new Error('WorkBuddy 没开额度查询通道');
    const raw = Buffer.from(JSON.stringify(body ?? {}), 'utf8').toString('base64');
    const r = await rpc(`${channel}/http.fetch`, {
      method: 'POST', path: pathOnly,
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body_b64: raw,
    }, timeoutMs, 'call');
    const text = typeof r?.body_b64 === 'string' ? Buffer.from(r.body_b64, 'base64').toString('utf8') : '';
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: Number(r?.status) || 0, json };
  } finally {
    try { sock.destroy(); } catch { /* 已经断了 */ }
  }
}

/** 纯函数: billing 的账户积分响应 → 界面要的形状 (单测不联网) */
export function parseWorkbuddyCredits(payload: unknown, now = Date.now()): WorkbuddyCredits {
  const j = payload as any;
  if (j && typeof j === 'object' && typeof j.code === 'number' && j.code !== 0) {
    return { ok: false, error: typeof j.msg === 'string' && j.msg ? j.msg : `查询失败 (${j.code})`, at: now };
  }
  const data = j?.data && typeof j.data === 'object' ? j.data : null;
  if (!data) return { ok: false, error: 'WorkBuddy 没返回积分数据', at: now };
  const rawGroups: any[] = Array.isArray(data.CreditGroups) ? data.CreditGroups : Array.isArray(data.Packages) ? data.Packages : [];
  const groups: WorkbuddyCreditGroup[] = rawGroups.map((g) => {
    const kind = String(g?.Kind ?? g?.PackageCode ?? '');
    const total = num(g?.CycleTotalCapacity);
    const remaining = num(g?.CycleRemainCapacity);
    const used = typeof g?.CycleUsedCapacity === 'number' || typeof g?.CycleUsedCapacity === 'string' ? num(g.CycleUsedCapacity) : Math.max(0, total - remaining);
    /* 过期 / 周期结束: 秒或毫秒时间戳, 或日期字符串 (字段名各版本不一, 有哪个用哪个) */
    const endRaw = g?.ExpireTime ?? g?.ExpiredAt ?? g?.ExpireAt ?? g?.CycleEndTime ?? g?.EndTime;
    const endNum = typeof endRaw === 'number' ? endRaw : typeof endRaw === 'string' && /^\d+$/.test(endRaw) ? Number(endRaw) : typeof endRaw === 'string' ? Date.parse(endRaw) : NaN;
    const expiresAt = Number.isFinite(endNum) && endNum > 0 ? (endNum < 1e12 ? endNum * 1000 : endNum) : undefined;
    return { kind, name: typeof g?.Name === 'string' && g.Name ? g.Name : GROUP_NAMES[kind] ?? (kind || '积分'), total: round2(total), used: round2(used), remaining: round2(remaining), ...(expiresAt ? { expiresAt } : {}) };
  }).filter((g) => g.total > 0 || g.used > 0 || g.remaining > 0);
  const total = round2(typeof data.TotalCredits !== 'undefined' ? num(data.TotalCredits) : groups.reduce((s, g) => s + g.remaining, 0));
  const remaining = round2(groups.reduce((s, g) => s + g.remaining, 0));
  const used = round2(groups.reduce((s, g) => s + g.used, 0));
  return {
    ok: true,
    total: round2(Math.max(total, remaining + used)),
    used,
    remaining,
    groups,
    plan: typeof data.SubscriptionPackageName === 'string' && data.SubscriptionPackageName ? data.SubscriptionPackageName : null,
    isPaid: data.IsPaidUser === true,
    at: now,
  };
}

let cache: { at: number; v: WorkbuddyCredits } | null = null;

export function peekWorkbuddyCredits(): WorkbuddyCredits | null {
  return cache?.v ?? null;
}

/** 查一次账户积分 (缓存 60 秒; force = 现在问一遍) */
export async function fetchWorkbuddyCredits(force = false, opts: { home?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<WorkbuddyCredits> {
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.v;
  const ep = readEndpoint(opts.home, opts.env);
  if (!ep) return { ok: false, error: 'WorkBuddy 没在运行 (找不到本机登录态)', at: Date.now() };
  try {
    const r = await ipcFetch(ep, '/billing/meter/get-user-resource-summary', {}, opts.timeoutMs ?? 8_000);
    if (r.status < 200 || r.status >= 300) {
      const msg = typeof (r.json as any)?.msg === 'string' ? (r.json as any).msg : `HTTP ${r.status}`;
      return { ok: false, error: `WorkBuddy 额度接口 ${msg}`, at: Date.now() };
    }
    const v = parseWorkbuddyCredits(r.json);
    if (v.ok) cache = { at: v.at, v };
    return v;
  } catch (err: any) {
    return { ok: false, error: err?.message ? String(err.message) : '连不上 WorkBuddy', at: Date.now() };
  }
}
