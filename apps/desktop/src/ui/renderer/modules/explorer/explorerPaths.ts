import { isAbsPath, normalizePath, relativeToWorkspace, resolveWorkspacePath } from '../../utils/pathUtils';

/** IPC uses native separators; the tree's path operations use forward slashes. */
export function unwrapExplorerEntries<T extends { path: string }>(result: {
  success?: boolean; files?: T[]; error?: string;
} | undefined): T[] {
  if (!result?.success || !Array.isArray(result.files)) {
    throw new Error(result?.error || 'Could not read directory');
  }
  return result.files.map((entry) => ({ ...entry, path: normalizePath(entry.path) }));
}

/** File watcher events carry native paths, including Windows separators. */
export function explorerParent(path: string): string | undefined {
  const normalized = normalizePath(path);
  if (!normalized.includes('/')) return undefined;
  return resolveWorkspacePath('..', normalized);
}

/** Return real ancestor paths, not comparison keys or prefix-matched sibling paths. */
export function explorerAncestors(targetPath: string, workspacePath: string): string[] {
  const root = normalizePath(workspacePath);
  const target = resolveWorkspacePath(targetPath, root);
  const relative = relativeToWorkspace(target, root);
  if (relative === '.') return [root];
  if (isAbsPath(relative) || relative === '..' || relative.startsWith('../')) return [];
  const parents = [root];
  let current = root;
  for (const segment of relative.split('/').slice(0, -1)) {
    current = resolveWorkspacePath(segment, current);
    parents.push(current);
  }
  return parents;
}
