import { describe, it, expect } from 'vitest';
import { shouldUsePrintMode, parsePrintArgs } from '../printMode.js';

describe('Codex CLI Parity: exec & review subcommands', () => {
  it('routes exec and review subcommands into fast headless print mode', () => {
    expect(shouldUsePrintMode(['exec', '--json', 'run tests'])).toBe(true);
    expect(shouldUsePrintMode(['review', '--base', 'main'])).toBe(true);
    expect(shouldUsePrintMode(['--help'])).toBe(false);
  });

  it('parses exec flags (--sandbox, --effort, --json) accurately', () => {
    const opts = parsePrintArgs([
      'exec', '--sandbox', 'danger-full-access', '--effort', 'high', '--json', 'fix the build',
    ]);
    expect(opts.subcommand).toBe('exec');
    expect(opts.sandbox).toBe('danger-full-access');
    expect(opts.yolo).toBe(true);
    expect(opts.effort).toBe('high');
    expect(opts.json).toBe(true);
    expect(opts.prompt).toBe('fix the build');
  });

  it('parses review flags (--base / --commit / --uncommitted) and defaults to read-only sandbox', () => {
    const byBase = parsePrintArgs(['review', '--base', 'main', '--json']);
    expect(byBase.subcommand).toBe('review');
    expect(byBase.sandbox).toBe('read-only');
    expect(byBase.json).toBe(true);
    expect(byBase.prompt).toContain('git diff main...HEAD');

    const byCommit = parsePrintArgs(['review', '--commit', 'deadbeef', 'security']);
    expect(byCommit.prompt).toContain('git show deadbeef');
    expect(byCommit.prompt).toContain('Focus area: security');
  });

  it('CX-134 / CX-135 / CX-136: parses --jsonl, --output-schema, and exec --resume <sessionId>', () => {
    const opts = parsePrintArgs([
      'exec',
      '--jsonl',
      '--output-schema', 'schema.json',
      '--resume', 'session_20261226_080000_abcd',
      'continue fixing tests',
    ]);
    expect(opts.subcommand).toBe('exec');
    expect(opts.jsonl).toBe(true);
    expect(opts.outputSchemaPath).toBe('schema.json');
    expect(opts.resumeId).toBe('session_20261226_080000_abcd');
    expect(opts.prompt).toBe('continue fixing tests');
  });
});
