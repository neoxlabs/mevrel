export interface OpenProjectWorkspaceOptions {
  silent?: boolean;
  inCurrentWindow?: boolean;
}

export async function openProjectWorkspace(
  path: string,
  options: OpenProjectWorkspaceOptions | undefined,
  focusExistingWorkspace: (path: string) => Promise<boolean>,
  switchWorkspace: (path: string, addToRecent: boolean, silent?: boolean) => Promise<unknown>,
): Promise<void> {
  if (!path || path.startsWith('__time__')) return;
  if (!options?.inCurrentWindow && await focusExistingWorkspace(path)) return;
  await switchWorkspace(path, true, options?.silent);
}
