/* 'monaco-editor' 在 vite 里指向本地 fork (packages/editor-engine/out/monaco-editor), 语言包在 fork 自己的 esm/vs/nls/lang 下 ——
 * 文案按序号对应, 必须用同一次构建出来的那份, 不能拿 node_modules 里官方版的 */
import 'monaco-editor/esm/vs/nls/lang/zh-cn.js';
import { getGlobalLanguage } from '../../../hooks/useI18n';

if (getGlobalLanguage() !== 'zh') {
  delete (globalThis as { _VSCODE_NLS_MESSAGES?: unknown })._VSCODE_NLS_MESSAGES;
  delete (globalThis as { _VSCODE_NLS_LANGUAGE?: unknown })._VSCODE_NLS_LANGUAGE;
}
