import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { settleIntoShell } from './lib/instance.mjs';
import { SEL } from './lib/ui.mjs';

for (const button of ['.neox-mode-pick__btn', '.neox-mode-seg__btn']) {
  test('a ready renderer skips onboarding: ' + button, async () => {
    const dom = { querySelector: (sel) => sel.split(',').some(s => s.trim() === button) ? {} : null };
    let reads = 0;
    const page = { evaluate: async (fn, selector) => {
      assert.equal(selector, SEL.shellReady);
      ++reads;
      return runInNewContext('(' + fn.toString() + ')(selector)', { document: dom, selector });
    } };
    await settleIntoShell(page);
    assert.equal(reads, 1); // no onboarding IPC, reload, or retry
  });
}
