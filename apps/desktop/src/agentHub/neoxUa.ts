/**
 * E-03 我们自己发的请求 (额度 / 余额 / 新版本查询) User-Agent 一律老实写 Neox, 不冒充官方 CLI。
 *   版本取主进程启动时写进环境的 NEOX_CLIENT_VERSION (main.ts), 拿不到就只写 Neox-Desktop。
 */
export function neoxUa(): string {
  const v = (process.env.NEOX_CLIENT_VERSION ?? '').replace(/[^\w.+-]/g, '').slice(0, 32);
  return v ? `Neox-Desktop/${v}` : 'Neox-Desktop';
}
