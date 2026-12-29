/**
 * Agent Hub 详情页「Neox 改过的设置」(H-06): 对话里说「Codex 推理开高」之类, Neox 代改了它的配置 ——
 *   这里一行一次: 时间 · 改了什么 (旧 → 新) · 还原。还原本身也会留一条, 可以再还原回去。没改过就不出这张卡。
 */

import React from 'react';

type Item = { id: string; at: number; restoreOf: string | null; changes: Array<{ setting: string; from: string | null; to: string | null }> };
type Api = { directorSettingsHistory?: (req: { agent: string; restore?: string }) => Promise<{ ok: boolean; message?: string; items: Item[] }> };
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

const NAME: Record<string, { zh: string; en: string }> = {
  model: { zh: '模型', en: 'Model' },
  reasoning_effort: { zh: '推理强度', en: 'Effort' },
  approval_policy: { zh: '审批', en: 'Approval' },
};
const when = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

export const HubSettingsHistory: React.FC<{ agentId: string; isZh: boolean; onRestored?: () => void; labels?: Record<string, string> }> = ({ agentId, isZh, onRestored, labels }) => {
  const [items, setItems] = React.useState<Item[]>([]);
  const [note, setNote] = React.useState<string | null>(null);
  const load = React.useCallback(async (restore?: string) => {
    const r = await api().directorSettingsHistory?.({ agent: agentId, ...(restore ? { restore } : {}) });
    if (!r) return;
    setItems(r.items);
    setNote(restore ? r.message ?? null : null);
    if (restore) onRestored?.();
  }, [agentId, onRestored]);
  React.useEffect(() => { void load(); }, [load]);
  if (!items.length) return null;
  return (
    <section className="nx-hub-card nx-hub-hist-card">
      <header><b>{isZh ? 'Mevrel 改过的设置' : 'Changed by Mevrel'}</b></header>
      {note && <div className="nx-hub-note">{note}</div>}
      {items.map((it) => (
        <div key={it.id} className="nx-hub-chg">
          <time>{when(it.at)}</time>
          <span className="nx-hub-chg-what">
            {it.restoreOf && <em>{isZh ? '还原 · ' : 'Undo · '}</em>}
            {it.changes.filter((c) => c.from !== c.to).map((c, i) => (
              <span key={i}>{(isZh ? labels?.[c.setting] ?? NAME[c.setting]?.zh : NAME[c.setting]?.en) ?? c.setting} <s>{c.from ?? '—'}</s> → <b>{c.to ?? '—'}</b></span>
            ))}
          </span>
          <button type="button" className="nx-hub-btn" onClick={() => void load(it.id)}>{isZh ? '还原' : 'Undo'}</button>
        </div>
      ))}
    </section>
  );
};

export default HubSettingsHistory;
