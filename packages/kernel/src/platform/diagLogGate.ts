
let cached: { raw: string; all: boolean; channels: Set<string> } | null = null;

function parse(): { raw: string; all: boolean; channels: Set<string> } {
  const raw = (process.env.NEOX_DIAG_LOG ?? '').trim();
  if (!cached || cached.raw !== raw) {
    const all = raw === '1' || raw.toLowerCase() === 'all' || raw.toLowerCase() === 'true';
    const channels = new Set(
      raw && !all ? raw.split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean) : [],
    );
    cached = { raw, all, channels };
  }
  return cached;
}

/**
 * 这个通道的诊断日志该不该写。
 * @param channel 通道名 (如 'tool-trace' / 'explore' / 'mobile-bridge' / 'workspace-watcher')
 */
export function isDiagLogEnabled(channel: string): boolean {
  const { all, channels } = parse();
  if (all) return true;
  if (channels.size === 0) return false;
  return channels.has(channel.toLowerCase());
}

/** CLI 的 --debug 同样算打开 (沿用既有习惯, 不逼用户学新开关) */
export function isCliDebugFlagPresent(): boolean {
  try {
    return process.argv.includes('--debug') || process.argv.includes('--debug-console');
  } catch {
    return false;
  }
}
