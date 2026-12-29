/**
 * 回复里引用知识库条目 (`.neox/knowledge/…/x.md`) 时, 显示成「知识库 · 条目标题」胶囊, 不露内部路径。
 * 标题从知识库条目列表里按路径查; 查不到用文件名。点开在右栏看原条目。
 */
import { useEffect, useState } from 'react';

const KNOWLEDGE_PATH_RE = /(?:^|[/\\])\.neox[/\\]knowledge[/\\].+\.md$/i;

export function isKnowledgeCardPath(p: string): boolean {
  return KNOWLEDGE_PATH_RE.test(p.trim());
}

type CardRow = { title?: string; displayPath?: string };
let cache: { at: number; rows: Promise<CardRow[]> } | null = null;

function loadCards(): Promise<CardRow[]> {
  if (cache && Date.now() - cache.at < 30_000) return cache.rows;
  const api = (window as any).neox;
  const rows: Promise<CardRow[]> = api?.knowledgeListCards
    ? api.knowledgeListCards().then((r: any) => (r?.ok && Array.isArray(r.cards) ? r.cards : []), () => [])
    : Promise.resolve([]);
  cache = { at: Date.now(), rows };
  return rows;
}

function norm(p: string): string {
  const s = p.replace(/\\/g, '/');
  const i = s.indexOf('.neox/knowledge/');
  return i >= 0 ? s.slice(i) : s;
}

export function KnowledgeSourceChip({ path, zh }: { path: string; zh: boolean }) {
  const fallback = (path.split(/[/\\]/).pop() || path).replace(/\.md$/i, '');
  const [title, setTitle] = useState(fallback);
  useEffect(() => {
    let alive = true;
    const key = norm(path);
    void loadCards().then((rows) => {
      const hit = rows.find((c) => c.displayPath && norm(c.displayPath) === key);
      if (alive && hit?.title) setTitle(hit.title);
    });
    return () => { alive = false; };
  }, [path]);
  const open = () => window.dispatchEvent(new CustomEvent('neox:open-path', { detail: { path: path.trim() } }));
  return (
    <span
      className="md-file-chip md-kb-chip"
      role="button"
      tabIndex={0}
      title={path}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); open(); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
    >
      <svg className="md-kb-chip__icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M4 19.5V5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2.5Z" />
        <path d="M8 7h7" />
      </svg>
      <span className="md-kb-chip__kind">{zh ? '知识库' : 'Knowledge'}</span>
      <span className="md-file-chip__name">{title}</span>
    </span>
  );
}
