import { dispatchOpFailedFromError } from '../components/notifyEvents';
import { isAbsPath, isPseudoEllipsisPath, resolveWorkspacePath } from './pathUtils';

type FileAction = 'open' | 'reveal';
type Result = { success: boolean; error?: string };
type FileActionBridge = {
  surfaceOpenExternal?: (path: string) => Promise<Result>;
  fsRevealInFinder?: (path: string) => Promise<Result>;
};

/** Never send a display path, URL or unresolved relative name to a native file action. */
export function localFileActionPath(path: string, workspacePath?: string): string | undefined {
  const source = path.trim();
  if (!source || /^(?![a-z]:[\\/])[a-z][a-z0-9+.-]*:/i.test(source) || isPseudoEllipsisPath(source)) return;
  const resolved = resolveWorkspacePath(source, workspacePath);
  return isAbsPath(resolved) && !isPseudoEllipsisPath(resolved) ? resolved : undefined;
}

export async function runLocalFileAction(action: FileAction, path: string, isZh: boolean): Promise<boolean> {
  const op = action === 'open'
    ? (isZh ? '打开文件' : 'Open file')
    : (isZh ? '在文件夹中显示' : 'Show in folder');
  try {
    const target = localFileActionPath(path);
    if (!target) throw new Error(isZh ? '无法确定文件位置' : 'The file location could not be resolved');
    const api = (window as Window & { neox?: FileActionBridge }).neox;
    const run = action === 'open' ? api?.surfaceOpenExternal : api?.fsRevealInFinder;
    if (!run) throw new Error(isZh ? '当前版本不支持此操作' : 'This action is unavailable in this build');
    const result = await run(target);
    if (result?.success !== true) throw new Error(result?.error || (isZh ? '系统未能完成操作' : 'The system could not complete the action'));
    return true;
  } catch (error) {
    dispatchOpFailedFromError(op, error);
    return false;
  }
}
