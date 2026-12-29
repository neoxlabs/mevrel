export function settleStreamText(
  streamed: string,
  completionText: string | undefined,
  strip: (t: string | undefined) => string | undefined,
): string;
export function settleStreamText(
  streamed: string | undefined,
  completionText: string | undefined,
  strip: (t: string | undefined) => string | undefined,
): string | undefined;
export function settleStreamText(
  streamed: string | undefined,
  completionText: string | undefined,
  strip: (t: string | undefined) => string | undefined,
): string | undefined {
  const base = (streamed && streamed.length > 0) ? streamed : (completionText ?? streamed);
  const tailLost = !!base && !!completionText
    && completionText.length > base.length
    && completionText.startsWith(base);
  return strip(tailLost ? completionText : base);
}

export function lateTailAfterTools(
  timeline: ReadonlyArray<{ id: string; type: string; detail?: string }>,
  entryId: string,
  completionText: string | undefined,
): string | null {
  const at = timeline.findIndex((e) => e.id === entryId);
  if (at < 0 || !completionText) return null;
  const toolsAfter = timeline.slice(at + 1).some((e) => e.type === 'tool_call' || e.type === 'tool_result' || e.type === 'tool_error');
  const shown = timeline[at]!.detail;
  if (!toolsAfter || !shown) return null;
  const base = shown.trim();
  if (!base || completionText.length <= base.length || !completionText.startsWith(base)) return null;
  const tail = completionText.slice(base.length).trim();
  return tail || null;
}
