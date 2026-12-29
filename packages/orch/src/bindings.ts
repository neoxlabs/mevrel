/**
 * 会话绑定 (哪个 Neox 会话由哪家在跑 + 对方的会话 id), 存在 ~/.neox/orch/sessions.json。
 * 不进 Neox 的数据库 —— Orch 是外挂, 纯净版没有这个文件也不缺任何东西。
 * 主进程 (建会话时写) 和 Agent 线程 (跑一轮时读) 是两个线程, 所以每次读都按 mtime 刷新。
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BindingStore, SessionBinding } from './types.js';

export function createFileBindingStore(file: string): BindingStore {
  let mtime = -1;
  let map = new Map<string, SessionBinding>();
  const load = () => {
    let m = -1;
    try { m = statSync(file).mtimeMs; } catch { /* 没文件 */ }
    if (m === mtime) return;
    mtime = m;
    map = new Map();
    if (m < 0) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      for (const b of Array.isArray(raw?.sessions) ? raw.sessions : []) if (b?.sessionId && b?.agent) map.set(b.sessionId, b);
    } catch { /* 坏文件当空 */ }
  };
  const save = () => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, sessions: [...map.values()] }, null, 2));
    renameSync(tmp, file);
    try { mtime = statSync(file).mtimeMs; } catch { /* ignore */ }
  };
  return {
    get(id) { load(); return map.get(id); },
    set(b) { load(); map.set(b.sessionId, b); save(); },
    patch(id, p) {
      load();
      const cur = map.get(id);
      if (!cur) return;
      map.set(id, { ...cur, ...p, updatedAt: Date.now() });
      save();
    },
    remove(id) { load(); if (map.delete(id)) save(); },
    list() { load(); return [...map.values()]; },
  };
}

export function createMemoryBindingStore(): BindingStore {
  const map = new Map<string, SessionBinding>();
  return {
    get: (id) => map.get(id),
    set: (b) => { map.set(b.sessionId, b); },
    patch: (id, p) => { const c = map.get(id); if (c) map.set(id, { ...c, ...p, updatedAt: Date.now() }); },
    remove: (id) => { map.delete(id); },
    list: () => [...map.values()],
  };
}
