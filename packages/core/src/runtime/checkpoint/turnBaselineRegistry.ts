
const baselines = new Map<string, string>();

/** orchestrator 在 startMessage 拿到 before commit 后登记。null/空 = 这轮没有文件基线。 */
export function setTurnFileBaseline(sessionId: string, commitId: string | null | undefined): void {
  if (!sessionId) return;
  if (commitId) baselines.set(sessionId, commitId);
  else baselines.delete(sessionId);
}

/** sessionSync 建对话检查点时读, 写进 CheckpointItem.fileCheckpointId。 */
export function getTurnFileBaseline(sessionId: string): string | undefined {
  return sessionId ? baselines.get(sessionId) : undefined;
}

export function clearTurnFileBaseline(sessionId: string): void {
  baselines.delete(sessionId);
}
