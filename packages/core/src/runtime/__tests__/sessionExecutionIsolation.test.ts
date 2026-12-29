import { describe, it, expect } from 'vitest';
import { runWithSessionScope } from '@mevrel/kernel';
import { getShellEnv } from '@mevrel/platform/platform/shellEnv.js';
import { getActiveSessionScratch } from '../shell/sessionScratch.js';
import { turnIntent } from '../turnIntent.js';

it('isolates user authorizations from background text, retries and preparation', () => {
  const prompt = 'notification /target';
  expect(turnIntent({ prompt, userInput: 'hello' }).userText).toBe('hello');
  for (const flags of [{ userInput: '' }, { isContinue: true }, { isRetry: true }, { prepareOnly: async () => {} }]) {
    expect(turnIntent({ prompt, ...flags }).userText).toBe('');
  }
  expect(turnIntent({ prompt: '', isResume: true })).toEqual({ recovery: true, answered: true, userText: '' });
});

describe('session environment', () => {
  it('keeps scratch and workspace local across interleaved tasks and nested scopes', async () => {
    const before = [process.env.NEOX_WORKDIR, process.env.NEOX_SESSION_TMP];
    const results = await Promise.all(['a', 'b'].map(sessionId => runWithSessionScope({
      sessionId, workspaceRoot: '/' + sessionId, scratchDir: '/tmp/' + sessionId,
    }, async () => {
      await new Promise(resolve => setTimeout(resolve, sessionId === 'a' ? 5 : 0));
      return runWithSessionScope({ sessionId }, () => {
        const env = getShellEnv();
        return [env.NEOX_WORKDIR, env.NEOX_SESSION_TMP, env.TMPDIR, env.TMP, env.TEMP, getActiveSessionScratch()];
      });
    })));
    expect(results).toEqual(['a', 'b'].map(id => ['/' + id, ...Array(5).fill('/tmp/' + id)]));
    expect([process.env.NEOX_WORKDIR, process.env.NEOX_SESSION_TMP]).toEqual(before);
  });
});
