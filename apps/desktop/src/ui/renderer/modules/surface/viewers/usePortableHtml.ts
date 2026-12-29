import { useEffect, useState } from 'react';
import { dispatchHint } from '../../../components/notifyEvents';
import { dirOf, inlineLocalAssets } from './htmlPortable';

/** Both HTML viewers must resolve file assets before running a sandboxed document. */
export function usePortableHtml(content: string, filePath: string | undefined, workspacePath: string | undefined, isZh: boolean) {
  const [result, setResult] = useState({ content: '', filePath: '', workspacePath, html: '' });
  useEffect(() => {
    if (!content || !filePath) return;
    let cancelled = false;
    const readBase64 = async (path: string): Promise<string | null> => {
      const api = (window as any).neox;
      const r = await api?.surfaceReadFile?.(path, { encoding: 'base64', ...(workspacePath ? { workspacePath } : {}) });
      return r?.success === false ? null : (typeof r === 'string' ? r : r?.content ?? null);
    };
    void inlineLocalAssets(content, dirOf(filePath), readBase64).then(r => {
      if (cancelled) return;
      setResult({ content, filePath, workspacePath, html: r.html });
      if (r.missing.length) {
        dispatchHint(isZh
          ? `有 ${r.missing.length} 个本地资源未能加载，请检查文件是否存在或有读取权限。`
          : `Could not load ${r.missing.length} local assets. Check the files and read permissions.`, 'warning');
      }
    }).catch(() => {
      if (!cancelled) setResult({ content, filePath, workspacePath, html: content });
    });
    return () => { cancelled = true; };
  }, [content, filePath, workspacePath, isZh]);
  if (!content || !filePath) return { html: content, loading: false };
  const ready = result.content === content && result.filePath === filePath && result.workspacePath === workspacePath;
  return { html: ready ? result.html : '', loading: !ready };
}
