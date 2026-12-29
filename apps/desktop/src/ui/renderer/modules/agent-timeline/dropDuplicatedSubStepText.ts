import type { TimelineEntry } from '../../utils/workspaceUtils';

const TOOL_TYPES = new Set(['tool_call', 'edit_file', 'file_stream', 'tool_error']);

export function dropDuplicatedSubStepText(entries: TimelineEntry[]): TimelineEntry[] {
  const live: string[] = [];
  let hasSubStep = false;
  for (const e of entries) {
    const id = String(e.id ?? '');
    if (id.startsWith('sub-step-')) { hasSubStep = true; continue; }
    if (id.startsWith('msg-') && e.type === 'assistant_message') {
      const t = String(e.detail ?? e.description ?? '').trim();
      if (t) live.push(t);
    }
  }
  if (!hasSubStep) return entries;
  const liveSteps = entries.filter((e) => !String(e.id ?? '').startsWith('sub-step-') && (e as { toolCallId?: string }).toolCallId);
  const used = new Set<TimelineEntry>();
  const dup = new Set<TimelineEntry>();
  for (const e of entries) {
    if (!String(e.id ?? '').startsWith('sub-step-') || !TOOL_TYPES.has(String(e.type))) continue;
    const name = (e as { toolName?: string }).toolName;
    const ts = Number(e.timestamp ?? 0);
    const m = liveSteps.find((l) => !used.has(l) && (l as { toolName?: string }).toolName === name && Math.abs(Number(l.timestamp ?? 0) - ts) < 3000);
    if (m) { used.add(m); dup.add(e); }
  }
  if (!live.length && dup.size === 0) return entries;
  return entries.filter((e) => {
    if (!String(e.id ?? '').startsWith('sub-step-')) return true;
    if (TOOL_TYPES.has(String(e.type))) return !dup.has(e);
    if (e.type !== 'assistant_message') return true;
    const t = String(e.detail ?? e.description ?? '').trim();
    return !t || !live.some((full) => full.includes(t));
  });
}
