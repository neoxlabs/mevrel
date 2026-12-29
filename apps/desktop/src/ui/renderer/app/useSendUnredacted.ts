import { useEffect, type MutableRefObject } from 'react';

export function useSendUnredacted(
  activeSessionIdRef: MutableRefObject<string | null | undefined>,
  rewindToUserMessage: (sid: string, entryId: string, what: string) => Promise<boolean>,
  sendPrompt: (text: string, opts?: { skipRedaction?: boolean }) => Promise<void>,
): void {
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ entryId?: string; text?: string }> | undefined)?.detail;
      const entryId = detail?.entryId;
      const text = (detail?.text ?? '').trim();
      const sid = activeSessionIdRef.current;
      if (!entryId || !text || !sid) return;
      void (async () => {
        if (await rewindToUserMessage(sid, entryId, '原样发送')) await sendPrompt(text, { skipRedaction: true });
      })();
    };
    window.addEventListener('neox:message:send-unredacted', handler);
    return () => window.removeEventListener('neox:message:send-unredacted', handler);
  }, [activeSessionIdRef, sendPrompt, rewindToUserMessage]);
}
