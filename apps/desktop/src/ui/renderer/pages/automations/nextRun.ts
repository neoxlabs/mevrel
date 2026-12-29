/* 5 段 cron 的下一次触发时间 (本地时区) —— 定时任务页「下次」那一列用。
 * 跟 packages/core/src/tools/cronTools.ts 的 nextCronRunMs 同一套规则 (分 时 日 月 周; 星号 / 列表 / 区间 / 步长),
 * renderer 不直接引 core, 这里只做展示用的一份; 算不出返回 null。 */

function field(spec: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of spec.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1;
    if (!step) return null;
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-').map(Number);
      lo = a;
      hi = b ?? (m[2] ? max : a);
    }
    if (lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function nextRunMs(expr: string, from: number = Date.now()): number | null {
  const p = expr.trim().split(/\s+/);
  if (p.length !== 5) return null;
  const mi = field(p[0], 0, 59);
  const ho = field(p[1], 0, 23);
  const dm = field(p[2], 1, 31);
  const mo = field(p[3], 1, 12);
  const dwRaw = field(p[4], 0, 7);
  if (!mi || !ho || !dm || !mo || !dwRaw) return null;
  const dw = new Set([...dwRaw].map((d) => d % 7));
  const domAny = p[2] === '*';
  const dowAny = p[4] === '*';
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  /* 一年之内找; 日 / 周都限定时按标准 cron 是「或」 */
  const limit = from + 366 * 86_400_000;
  while (d.getTime() < limit) {
    const dayOk = domAny && dowAny ? true
      : domAny ? dw.has(d.getDay())
      : dowAny ? dm.has(d.getDate())
      : dm.has(d.getDate()) || dw.has(d.getDay());
    if (!mo.has(d.getMonth() + 1) || !dayOk) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
    if (!ho.has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (!mi.has(d.getMinutes())) { d.setMinutes(d.getMinutes() + 1); continue; }
    return d.getTime();
  }
  return null;
}
