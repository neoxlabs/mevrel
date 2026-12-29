type E = { id?: string; type?: string; detail?: unknown; content?: unknown; text?: unknown; title?: unknown };

const textOf = (e: E) => String([e.detail, e.content, e.text, e.title].find((v) => typeof v === 'string' && (v as string).trim()) ?? '');
const norm = (s: string) => s.replace(/\s+/g, '');
const isStepCopy = (e: E) => /^sub-(prompt|step|result)-/.test(String(e.id ?? ''));
const isLiveCopy = (e: E) => /^msg-(injected|assistant)-/.test(String(e.id ?? ''));
const isMsg = (e: E) => e.type === 'user_message' || e.type === 'assistant_message';

export function dropStreamCopies<T extends E>(entries: T[]): T[] {
  const stepTexts = entries.filter((e) => isMsg(e) && isStepCopy(e)).map((e) => norm(textOf(e)));
  if (!stepTexts.length) return entries;
  const pool = stepTexts.join('\u0000');
  return entries.filter((e) => {
    if (!isMsg(e) || !isLiveCopy(e)) return true;
    const paras = textOf(e).split(/\n\s*\n/).map(norm).filter(Boolean);
    return !(paras.length > 0 && paras.every((p) => pool.includes(p)));
  });
}
