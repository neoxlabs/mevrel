import { afterEach, describe, expect, it, vi } from 'vitest';

async function onPlatform(platform: string) {
  vi.resetModules();
  vi.stubGlobal('navigator', { platform });
  return import('../keymap');
}
function key(key: string, fields: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...fields } as KeyboardEvent;
}
afterEach(() => vi.unstubAllGlobals());

describe('custom shortcuts: recording, old persisted aliases, and execution agree', () => {
  for (const [platform, mod] of [['Win32', 'ctrlKey'], ['MacIntel', 'metaKey']] as const) {
    it(platform, async () => {
      const api = await onPlatform(platform);
      for (const [dom, saved] of [['ArrowLeft','Left'], ['ArrowRight','Right'], ['ArrowUp','Up'], ['ArrowDown','Down'],
        ['Escape','Esc'], ['Enter','Return'], [' ','Space'], ['+','Plus']]) {
        const e = key(dom, { [mod]: true });
        expect(api.matchesShortcut(e, api.eventToShortcut(e)), dom).toBe(true);
        expect(api.matchesShortcut(e, 'mod+' + saved)).toBe(true);
        expect(api.formatShortcut('mod+'+saved)).toBe(api.formatShortcut(api.eventToShortcut(e)));
      }
      expect(api.matchesShortcut(key('+', { [mod]: true }), 'mod++')).toBe(true);
      expect(api.findConflicts('mod+OPTION+n')).toContain('file.newFile');
    });
  }
  it('Cmd+Option+N also matches the macOS dead-key form; plain IME/AltGr remains text', async () => {
    const mac = await onPlatform('MacIntel');
    const opt = key('Dead', {code:'KeyN',metaKey:true,altKey:true});
    expect(mac.eventToShortcut(opt)).toBe('Cmd+Alt+N');
    expect(mac.matchesShortcut(opt,'Cmd+Alt+N')).toBe(true);
    expect(mac.eventToShortcut(key('Dead',{altKey:true}))).toBe('');
    expect(mac.eventToShortcut(key('a',{isComposing:true}))).toBe('');
    const win = await onPlatform('Win32');
    const altgr = key('n', {ctrlKey: true,altKey:true,getModifierState:name=>name==='AltGraph'});
    expect(win.matchesShortcut(altgr,'Ctrl+Alt+N')).toBe(false);
    expect(win.eventToShortcut(altgr)).toBe('');
  });
});
describe('shell only runs exact, unclaimed global commands', () => {
  for (const [platform, mod] of [['Win32', 'ctrlKey'], ['MacIntel', 'metaKey']] as const) {
    it(platform, async () => {
      const {getShellKeyboardAction} = await onPlatform(platform);
      expect(getShellKeyboardAction(key('n',{[mod]:true}))).toBe('newSession');
      expect(getShellKeyboardAction(key('k',{[mod]:true}))).toBe('search');
      expect(getShellKeyboardAction(key('F',{[mod]:true,shiftKey:true}))).toBe('search');
      for (const flags of [{altKey:true},{shiftKey:true},{defaultPrevented:true},{isComposing:true},{repeat:true}]) {
        expect(getShellKeyboardAction(key('n',{[mod]:true,...flags}))).toBeNull();
        expect(getShellKeyboardAction(key('k',{[mod]:true,...flags}))).toBeNull();
      }
      const editor = {closest:()=>({})} as unknown as EventTarget;
      expect(getShellKeyboardAction(key('F',{[mod]:true,shiftKey:true,target:editor}))).toBeNull();
    });
  }
});
