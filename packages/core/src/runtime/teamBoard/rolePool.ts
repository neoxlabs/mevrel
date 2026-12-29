/**
 * 角色成员池 (11-29 动态调配)
 *
 *   用户长期定的分工: 一个角色 → 一串成员 (本机 Agent / Neox 模型), 排在前的优先。
 *   派发时只写 agent(role: "实现"), 由这里现挑一个: 额度到线 / 满员的跳过, 换下一个。
 *   同一角色同时派几块, 会按各成员的上限分到不同成员上 —— 「几个 Codex + DeepSeek」并行。
 *
 *   core 只定接口; 谁来挑 (读分工表、看额度、看谁在跑) 由宿主登记 (桌面端 director/roster.ts)。
 *   会话里 assign_roles 记的分工优先于这里 (用户这一轮说的压过长期设置)。
 */

export type RolePick =
  /** 挑中了: model = 外部执行者 id 或 Neox 模型 id; note = 一句为什么 (回给统筹) */
  | { model: string; note?: string }
  /** 这个角色有成员, 但现在一个都用不了 */
  | { error: string };

export type RolePoolPicker = (role: string, ctx: { teamId: string; cwd?: string; running: Array<{ model?: string; role?: string }> }) => RolePick | null | Promise<RolePick | null>;

let picker: RolePoolPicker | null = null;

export function registerRolePoolPicker(p: RolePoolPicker | null): void {
  picker = p;
}

/** null = 没登记 / 分工表里没这个角色 (照原来: 继承统筹的模型) */
export async function pickRoleMember(role: string, ctx: Parameters<RolePoolPicker>[1]): Promise<RolePick | null> {
  if (!picker || !role.trim()) return null;
  try { return await picker(role, ctx); } catch { return null; }
}
