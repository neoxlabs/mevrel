/**
 * 全新安装首次启动 (11-18 用户报 Windows 新机器: 「Neox 启动失败 no such table: agent_turn_metrics · 失败阶段 sqlite_open」)。
 *
 * 4.2.3 起补列 (safeAddColumn) 跑在建表之前, 全新库还没有 agent_turn_metrics → ALTER TABLE 抛错 → 启动关键路径失败。
 * 80f659b18 改成表不存在就跳过; 这里用真实 NeoxDatabase 在空目录里打开一次, 锁住「新机器第一次打开不报错、
 * 埋点表和后补的列都在」, 以后谁再把补列挪到建表前面会直接红。
 */
import { afterAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

async function openFresh() {
  process.env.NEOX_DB_ENCRYPT = '0';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-fresh-db-'));
  dirs.push(dir);
  const { NeoxDatabase } = await import('../database.js');
  return { NeoxDatabase, file: path.join(dir, 'neox.db') };
}

describe('全新库首次打开 (新机器首启)', () => {
  it('不抛错, 埋点表带齐后补的列', async () => {
    const { NeoxDatabase, file } = await openFresh();
    const db = new NeoxDatabase(file);
    const raw = (db as unknown as { db: { prepare: (s: string) => { all: () => Array<{ name: string }> } } }).db;
    const cols = raw.prepare('PRAGMA table_info("agent_turn_metrics")').all().map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['gap_ms', 'max_gap_ms', 'command_failures', 'turn_error', 'interrupt_ms', 'interrupt_tool_abandoned']));
    expect(raw.prepare('PRAGMA table_info("agent_tool_metrics")').all().map((c) => c.name)).toContain('failure_class');
    db.close();
  });

  it('第二次打开同一个库 (老用户路径) 也不抛错', async () => {
    const { NeoxDatabase, file } = await openFresh();
    new NeoxDatabase(file).close();
    expect(() => new NeoxDatabase(file).close()).not.toThrow();
  });
});
