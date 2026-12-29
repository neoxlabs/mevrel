/**
 * IME 测试集 (V-36): 中文拼音 / 日文 / 韩文输入法在对话输入框里不丢字、不重复、组字中回车不发送。
 *
 * 测试环境是 node, 8000 行的 TimelineComposer 渲染不起来, 所以分两半:
 *   1. ComposerHarness 按输入框的接线 (非受控 textarea + React 镜像状态 + 组字 ref) 复刻那几个
 *      处理函数, 按键判定直接用真的 isImeKeyEvent; 文件末尾的源码闸钉住输入框确实是这么接的。
 *   2. Browser 按各内核真实的事件顺序 (Chromium mac / Chromium Windows TSF / Safari) 喂
 *      keydown / compositionstart / compositionupdate / input / compositionend, 没被 preventDefault
 *      的键执行浏览器默认动作 (回车换行、字符插入)。
 * 对照组: guard='none' (只认 key==='Enter' 的朴素写法) 和 guard='legacy' (修之前的
 * isComposing || Process) —— 证明这套序列确实能把老毛病复现出来, 不是怎么写都绿。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isImeKeyEvent } from '../../../utils/imeGuard';

type Guard = 'current' | 'legacy' | 'none';
type Engine = 'chromium-mac' | 'chromium-win' | 'safari';

interface FakeKey {
  key: string;
  keyCode: number;
  isComposing: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
}

function mkKey(key: string, keyCode: number, isComposing: boolean, shiftKey = false): FakeKey {
  return {
    key, keyCode, isComposing, shiftKey, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
}

/** 输入框接线的复刻 —— 对应 TimelineComposer 的 onChange / onCompositionStart / onCompositionEnd /
 *  onKey / submit / useLayoutEffect([value]), 以及简约态面板的 window 捕获 Esc。 */
class ComposerHarness {
  dom = { value: '' };
  /** React 镜像状态 (value) */
  state = '';
  /** composingRef */
  composing = false;
  sent: string[] = [];
  /** 程序回写 textarea.value 的次数 —— 每写一次原生撤销栈就断一次, 组字中写会拆掉组字 */
  domWrites = 0;
  menu = { open: false, idx: 0, picked: [] as number[] };
  panelOpen = true;
  /** 被页面 preventDefault 的输入法按键 —— 候选框会「按了没反应」 */
  imeKeysSwallowed = 0;

  constructor(private guard: Guard = 'current') {}

  /* setValue → 重渲染 → useLayoutEffect([value]): 组字中不回写 DOM */
  private setValue(v: string) {
    if (v === this.state) return;
    this.state = v;
    if (this.composing) return;
    if (this.dom.value !== v) {
      this.dom.value = v;
      this.domWrites++;
    }
  }

  private updateTriggers(v: string) {
    const open = /(?:^|\s)[/@]\S*$/.test(v);
    if (open && !this.menu.open) this.menu.idx = 0;
    this.menu.open = open;
  }

  onChange() {
    const next = this.dom.value;
    if (this.composing) return;
    this.setValue(next);
    this.updateTriggers(next);
  }

  onCompositionStart() { this.composing = true; }

  onCompositionEnd() {
    const next = this.dom.value;
    this.composing = false;
    this.setValue(next);
    this.updateTriggers(next);
  }

  private submit() {
    const t = this.dom.value.trim();
    if (!t) return;
    this.sent.push(t);
    this.setValue('');
    this.menu.open = false;
  }

  onKey(e: FakeKey) {
    const imeKey = isImeKeyEvent(e, this.composing);
    if (this.guard === 'current' && imeKey) return;
    if (this.guard === 'legacy' && (e.isComposing || e.key === 'Process')) return;
    const before = e.defaultPrevented;
    if (this.menu.open) {
      if (e.key === 'ArrowDown') { e.preventDefault(); this.menu.idx++; }
      else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        this.menu.picked.push(this.menu.idx);
        this.menu.open = false;
      }
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.submit();
    }
    if (imeKey && !before && e.defaultPrevented) this.imeKeysSwallowed++;
  }

  /** 简约态面板: window 捕获阶段的 Esc */
  onWindowKeyCapture(e: FakeKey) {
    if (e.key === 'Escape' && (this.guard !== 'current' || !isImeKeyEvent(e))) this.panelOpen = false;
  }

  /** 浏览器 / 输入法自己改 textarea (不算程序回写) */
  writeDomFromBrowser(v: string) { this.dom.value = v; }
}

const KEY_CODES: Record<string, number> = { Enter: 13, ' ': 32, Escape: 27, ArrowDown: 40, Tab: 9 };
const codeOf = (k: string) => KEY_CODES[k] ?? k.toUpperCase().charCodeAt(0);

/** 按内核的真实事件顺序驱动输入框 */
class Browser {
  private composing = false;
  private compStart = 0;

  constructor(private h: ComposerHarness, private engine: Engine) {}

  private dispatchKey(key: string, keyCode: number, isComposing: boolean): FakeKey {
    const ev = mkKey(key, keyCode, isComposing);
    this.h.onWindowKeyCapture(ev);
    this.h.onKey(ev);
    return ev;
  }

  /** 组字中的键: Windows TSF 报 Process, 其余报真实键名, keyCode 一律 229 */
  private imeKey(key: string, isComposing: boolean): FakeKey {
    return this.dispatchKey(this.engine === 'chromium-win' ? 'Process' : key, 229, isComposing);
  }

  private setPreedit(text: string) {
    this.h.writeDomFromBrowser(this.h.dom.value.slice(0, this.compStart) + text);
    this.h.onChange(); /* input, isComposing=true */
  }

  private startComposition() {
    this.composing = true;
    this.compStart = this.h.dom.value.length;
    this.h.onCompositionStart();
  }

  private endComposition(text: string) {
    this.setPreedit(text);
    this.composing = false;
    this.h.onCompositionEnd();
  }

  /** 普通键 (没在组字): 没被 preventDefault 就执行默认动作 */
  press(key: string, shiftKey = false) {
    const ev = mkKey(key, codeOf(key), false, shiftKey);
    this.h.onWindowKeyCapture(ev);
    this.h.onKey(ev);
    if (ev.defaultPrevented) return;
    const insert = key === 'Enter' ? '\n' : key.length === 1 ? key : '';
    if (!insert) return;
    this.h.writeDomFromBrowser(this.h.dom.value + insert);
    this.h.onChange();
  }

  type(text: string) { for (const ch of text) this.press(ch); }

  paste(text: string) {
    this.h.writeDomFromBrowser(this.h.dom.value + text);
    this.h.onChange();
  }

  /** 输入法吃掉一个键、预编辑串变成 text (拼音字母 / 假名 / 韩文字母 / 日文空格变换) */
  preedit(key: string, text: string) {
    this.imeKey(key, this.composing);
    if (!this.composing) this.startComposition();
    this.setPreedit(text);
  }

  /** 组字中的 ↑↓ (挑候选), 预编辑串不变 */
  candidateKey(key: string) {
    return this.imeKey(key, true);
  }

  /** 用 key 把预编辑串确认成 text (Enter 确认 / 空格或数字选词)。
   *  Chromium: keydown(229, isComposing) → compositionend;
   *  Safari:   compositionend → keydown(229, isComposing=false) —— 老判据漏的就是这一下。 */
  confirm(key: string, text: string) {
    if (this.engine === 'safari') {
      this.endComposition(text);
      this.dispatchKey(key, 229, false);
    } else {
      this.imeKey(key, true);
      this.endComposition(text);
    }
  }

  /** Esc 取消组字 */
  cancel() {
    this.imeKey('Escape', true);
    this.endComposition('');
  }

  /** 韩文: 下一个字母把当前音节顶出去, 自己开始下一个音节 */
  koreanNext(key: string, committed: string, nextPreedit: string) {
    this.imeKey(key, true);
    this.endComposition(committed);
    this.startComposition();
    this.setPreedit(nextPreedit);
  }

  /** 韩文: 回车 / 空格先把最后一个音节顶出去, 这个键本身再照常到页面 (Chromium 的顺序) */
  koreanFlush(key: 'Enter' | ' ', committed: string) {
    this.imeKey(key, true);
    this.endComposition(committed);
    this.press(key);
  }
}

function run(engine: Engine, guard: Guard = 'current') {
  const h = new ComposerHarness(guard);
  return { h, b: new Browser(h, engine) };
}

const ALL: Engine[] = ['chromium-mac', 'chromium-win', 'safari'];
const CHROMIUM: Engine[] = ['chromium-mac', 'chromium-win'];

/* ─────────────────────────── 中文拼音 ─────────────────────────── */

function typePinyinNihao(b: Browser) {
  b.preedit('n', 'n');
  b.preedit('i', 'ni');
  b.preedit('h', 'ni h');
  b.preedit('a', 'ni ha');
  b.preedit('o', 'ni hao');
}

describe.each(ALL)('中文拼音 · %s', (engine) => {
  it('空格选词: 组字中不发送, 「你好」恰好一次进框, 再回车才发', () => {
    const { h, b } = run(engine);
    typePinyinNihao(b);
    expect(h.state, '组字中不往 React 状态里灌预编辑串').toBe('');
    b.confirm(' ', '你好');
    expect(h.sent).toEqual([]);
    expect(h.dom.value).toBe('你好');
    expect(h.state).toBe('你好');
    b.press('Enter');
    expect(h.sent).toEqual(['你好']);
    expect(h.dom.value).toBe('');
    expect(h.state).toBe('');
  });

  it('回车上屏英文字母: 这一下回车不发送, 字母只进一次', () => {
    const { h, b } = run(engine);
    typePinyinNihao(b);
    b.confirm('Enter', 'nihao');
    expect(h.sent, '确认用的回车把半截拼音发出去了').toEqual([]);
    expect(h.dom.value).toBe('nihao');
    expect(h.dom.value).not.toContain('\n');
    b.press('Enter');
    expect(h.sent).toEqual(['nihao']);
  });

  it('组字中整段不回写 textarea.value (不拆组字、不断撤销栈), 只有发送后清空写一次', () => {
    const { h, b } = run(engine);
    b.type('hi ');
    typePinyinNihao(b);
    b.confirm('1', '你好');
    b.preedit('s', 's');
    b.preedit('h', 'shi');
    b.preedit('j', 'shi j');
    b.preedit('i', 'shi jie');
    b.confirm(' ', '世界');
    expect(h.domWrites,'打字过程中程序改过 .value, 撤销会乱').toBe(0);
    expect(h.dom.value).toBe('hi 你好世界');
    b.press('Enter');
    expect(h.sent).toEqual(['hi 你好世界']);
    expect(h.domWrites).toBe(1);
  });

  it('斜杠菜单开着时: 组字中的 ↓ / 回车归候选框, 不移动菜单、不选中、不 preventDefault', () => {
    const { h, b } = run(engine);
    b.press('/');
    expect(h.menu.open).toBe(true);
    b.preedit('t', 't');
    b.preedit('u', 'tu');
    b.candidateKey('ArrowDown');
    b.candidateKey('ArrowDown');
    expect(h.menu.idx).toBe(0);
    b.confirm('Enter', 'tu');
    expect(h.menu.picked).toEqual([]);
    expect(h.imeKeysSwallowed).toBe(0);
    expect(h.dom.value).toBe('/tu');
    expect(h.menu.open, '组字结束要重跑触发器').toBe(true);
    b.press('Enter');
    expect(h.menu.picked).toEqual([0]);
    expect(h.sent).toEqual([]);
  });

  it('Esc 取消拼音: 只取消组字, 不收简约态面板', () => {
    const { h, b } = run(engine);
    typePinyinNihao(b);
    b.cancel();
    expect(h.panelOpen).toBe(true);
    expect(h.dom.value).toBe('');
    b.press('Escape');
    expect(h.panelOpen, '组字外的 Esc 照常收面板').toBe(false);
  });

  it('粘贴后接着打中文: 粘贴的字和确认的字各进一次', () => {
    const { h, b } = run(engine);
    b.paste('hello ');
    typePinyinNihao(b);
    b.confirm(' ', '你好');
    expect(h.dom.value).toBe('hello 你好');
    b.press('Enter');
    expect(h.sent).toEqual(['hello 你好']);
  });
});

/* ─────────────────────────── 日文 ─────────────────────────── */

function typeNihon(b: Browser) {
  b.preedit('n', 'n');
  b.preedit('i', 'に');
  b.preedit('h', 'にh');
  b.preedit('o', 'にほ');
  b.preedit('n', 'にほn');
  b.preedit('n', 'にほん');
  b.preedit(' ', '日本'); /* 空格变换, 仍在组字 */
}

describe.each(ALL)('日文 · %s', (engine) => {
  it('变换 + 回车确认不发送; 再按一次回车才发, 「日本」只进一次', () => {
    const { h, b } = run(engine);
    typeNihon(b);
    b.candidateKey('ArrowDown'); /* 挑别的候选 */
    b.confirm('Enter', '日本');
    expect(h.sent, '确认用的回车把消息发出去了').toEqual([]);
    expect(h.dom.value).toBe('日本');
    expect(h.state).toBe('日本');
    b.press('Enter');
    expect(h.sent).toEqual(['日本']);
    expect(h.dom.value).toBe('');
  });

  it('确认后接着组下一段: 前后两段都在, 不重复', () => {
    const { h, b } = run(engine);
    typeNihon(b);
    b.confirm('Enter', '日本');
    b.preedit('d', 'd');
    b.preedit('e', 'で');
    b.preedit('s', 'でs');
    b.preedit('u', 'です');
    b.confirm('Enter', 'です');
    expect(h.sent).toEqual([]);
    expect(h.dom.value).toBe('日本です');
    b.press('Enter');
    expect(h.sent).toEqual(['日本です']);
  });
});

/* ─────────────────────────── 韩文 ─────────────────────────── */

/** 한글: 两个音节, 第二个音节在回车时才被顶出来 */
function typeHangul(b: Browser) {
  b.preedit('g', 'ㅎ');
  b.preedit('k', '하');
  b.preedit('s', '한');
  b.koreanNext('r', '한', 'ㄱ');
  b.preedit('m', '그');
  b.preedit('f', '글');
}

describe.each(CHROMIUM)('韩文 · %s', (engine) => {
  it('回车顶出最后一个音节后照常发送: 「한글」恰好发一次, 框里不留 「글」', () => {
    const { h, b } = run(engine);
    typeHangul(b);
    expect(h.state, '前一个音节已提交').toBe('한');
    b.koreanFlush('Enter', '글');
    expect(h.sent).toEqual(['한글']);
    expect(h.dom.value).toBe('');
    expect(h.state).toBe('');
  });

  it('空格顶出音节: 「안녕 하세요」一个字不丢', () => {
    const { h, b } = run(engine);
    b.preedit('d', 'ㅇ');
    b.preedit('k', '아');
    b.preedit('s', '안');
    b.koreanNext('s', '안', 'ㄴ');
    b.preedit('u', '녀');
    b.preedit('d', '녕');
    b.koreanFlush(' ', '녕');
    expect(h.dom.value).toBe('안녕 ');
    b.preedit('g', 'ㅎ');
    b.preedit('k', '하');
    b.koreanNext('t', '하', 'ㅅ');
    b.preedit('p', '세');
    b.koreanNext('d', '세', 'ㅇ');
    b.preedit('y', '요');
    b.koreanFlush('Enter', '요');
    expect(h.sent).toEqual(['안녕 하세요']);
    expect(h.dom.value).toBe('');
  });

  it('@ 菜单开着时韩文回车: 先把音节确认进框, 再由真回车选中菜单项, 不发送', () => {
    const { h, b } = run(engine);
    b.press('@');
    b.preedit('g', 'ㅎ');
    b.preedit('k', '하');
    b.koreanFlush('Enter', '하');
    expect(h.dom.value).toBe('@하');
    expect(h.menu.picked).toEqual([0]);
    expect(h.sent).toEqual([]);
  });
});

/* ─────────────────────────── 对照组: 证明序列能复现老毛病 ─────────────────────────── */

describe('对照组 (测试集本身有牙齿)', () => {
  it('朴素写法 (只认 Enter): 拼音确认的回车把半截字母发出去', () => {
    const { h, b } = run('chromium-mac', 'none');
    typePinyinNihao(b);
    b.confirm('Enter', 'nihao');
    expect(h.sent.length).toBeGreaterThan(0);
  });

  it('朴素写法: 韩文最后一个音节回车 → 同一句发两遍', () => {
    const { h, b } = run('chromium-mac', 'none');
    typeHangul(b);
    b.koreanFlush('Enter', '글');
    expect(h.sent).toEqual(['한글', '한글']);
  });

  it('修之前的判据 (isComposing || Process): Safari 顺序下日文确认回车误发送', () => {
    const { h, b } = run('safari', 'legacy');
    typeNihon(b);
    b.confirm('Enter', '日本');
    expect(h.sent).toEqual(['日本']);
  });

  it('修之前的简约态 Esc: 取消拼音时把面板收了', () => {
    const { h, b } = run('chromium-mac', 'legacy');
    typePinyinNihao(b);
    b.cancel();
    expect(h.panelOpen).toBe(false);
  });
});

/* ─────────────────────────── 源码闸: 输入框确实是上面这么接的 ─────────────────────────── */

const code = (src: string) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => '\n'.repeat((m.match(/\n/g) ?? []).length))
    .replace(/^\s*\/\/.*$/gm, '');
const COMPOSER = code(readFileSync(join(__dirname, '..', 'TimelineComposer.tsx'), 'utf8'));
const PLAN_ROW = code(readFileSync(join(__dirname, '..', 'PlanStepRow.tsx'), 'utf8'));

describe('TimelineComposer 的接线跟测试集一致', () => {
  it('onKey 第一句就把输入法的键交还 (判据 = isImeKeyEvent + 组字 ref)', () => {
    const at = COMPOSER.indexOf('const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {');
    expect(at).toBeGreaterThan(0);
    const firstStmt = COMPOSER.slice(at).split('\n').slice(1).find((l) => l.trim())!;
    expect(firstStmt.trim()).toBe('if (isImeKeyEvent(e.nativeEvent, composingRef.current)) return;');
  });

  it('组字起止: start 置位; end 先清 ref 再按 DOM 值 setValue 并重跑触发器', () => {
    expect(COMPOSER).toMatch(/onCompositionStart=\{\(\) => \{ composingRef\.current = true; \}\}/);
    const at = COMPOSER.indexOf('onCompositionEnd={(e) => {');
    expect(at).toBeGreaterThan(0);
    const body = COMPOSER.slice(at, COMPOSER.indexOf('}}', at));
    const order = ['const next = e.currentTarget.value', 'composingRef.current = false', 'setValue(next)', 'updateTriggers(next'];
    const idx = order.map((s) => body.indexOf(s));
    idx.forEach((i, k) => expect(i, `${order[k]} 不在 onCompositionEnd 里`).toBeGreaterThan(-1));
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  it('发送按 DOM 取字 (组字刚结束那一下 React 状态可能还旧)', () => {
    const at = COMPOSER.indexOf('const submit = useCallback(() => {');
    expect(COMPOSER.slice(at, at + 800)).toMatch(/textareaRef\.current\?\.value \?\? value/);
  });

  /* 12-01: 模型选择器换成 Codex 式菜单, 旧的模型搜索框已删 (没有文字输入就没有组字问题) */
  it('简约态面板的 Esc、计划步骤改名都过 isImeKeyEvent', () => {
    expect(COMPOSER).toMatch(/if \(e\.key === 'Escape' && !isImeKeyEvent\(e\)\) \{\s*e\.stopPropagation\(\);\s*closeMinimalSurface\(\);/);
    expect(PLAN_ROW).toMatch(/if \(isImeKeyEvent\(e\.nativeEvent\)\) return;\s*if \(e\.key === 'Enter'\)/);
  });
});
