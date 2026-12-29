
import { AsyncLocalStorage } from 'node:async_hooks';
import { setNeoxSessionProvider } from '@mevrel/kernel';

const chatSessionAls = new AsyncLocalStorage<string>();

setNeoxSessionProvider(() => chatSessionAls.getStore());

export function runWithChatSession<T>(sessionId: string, fn: () => T): T {
  return chatSessionAls.run(sessionId, fn);
}

export function getCurrentChatSessionId(): string | undefined {
  return chatSessionAls.getStore();
}
