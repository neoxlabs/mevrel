/**
 * 输入法组字期间的按键归属 —— 对话输入框、内置终端、各处小输入框共用 (V-36)。
 *
 * 中 / 日 / 韩输入法组字时, 方向键挑候选、Enter 确认、Esc 取消、空格换字都是**给输入法的**。
 * 页面这时候要是接了这些键 (回车发送、菜单上下选、Esc 收面板、preventDefault), 结果就是
 * 发出去半截拼音 / 假名、最后一个韩文音节留在框里、候选框按了没反应。
 *
 * 判据四条, 任一成立就当是输入法的键:
 *   - composing:        调用方自己记的组字状态 (compositionstart 置位、compositionend 清掉)。
 *   - isComposing:      Chromium / Firefox 组字中的 keydown 会带上。
 *   - key === 'Process': Windows (TSF) 组字中的占位键。
 *   - keyCode 229:      Safari 会**先** compositionend、**再**发确认用的 Enter keydown,
 *                       那时 isComposing 已经是 false, 只剩 229 能认出来 (日文变换确认最典型);
 *                       Linux 上 IBus / fcitx 也有同样的顺序。
 *
 * 韩文例外要注意: 韩文最后一个音节是被下一个键「顶」出来的 —— Chromium 上按 Enter 是
 *   keydown(Enter, 229, isComposing) → compositionend → keydown(Enter, 13)。
 *   第一个归输入法, 第二个是真回车, 要照常发送。所以这里**不**做「compositionend 后 N 毫秒内的
 *   回车一律吞掉」那种时间窗 —— 那会让韩文回车得按两次。
 */

export interface ImeKeyLike {
  key?: string;
  keyCode?: number;
  which?: number;
  isComposing?: boolean;
}

/** 这个按键是不是输入法的: 是 → 页面一律不处理 (不发送、不选菜单、不收面板、不 preventDefault)。 */
export function isImeKeyEvent(e: ImeKeyLike, composing = false): boolean {
  return composing
    || e.isComposing === true
    || e.key === 'Process'
    || e.keyCode === 229
    || e.which === 229;
}
