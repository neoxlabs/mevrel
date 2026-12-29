import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  parseCsvRecords,
  renderBatchInstruction,
  runBatchAgentJob,
  createBatchAgentJobsTool,
} from '../batchAgentJobs.js';
import { agentPack } from '../../../tools/packs/builtinPacks.js';

describe('Multi-Agent Batch Jobs (spawn_agents_batch)', () => {
  it('parses RFC-4180 CSV with quoted commas, escaped quotes, and multiline fields', () => {
    const csv = [
      'id,file,note',
      '1,"src/a,b.ts","Check ""strict"" mode"',
      '2,src/c.ts,"Line 1',
      'Line 2"',
    ].join('\r\n');

    const rows = parseCsvRecords(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      id: '1',
      file: 'src/a,b.ts',
      note: 'Check "strict" mode',
    });
    expect(rows[1]).toEqual({
      id: '2',
      file: 'src/c.ts',
      note: 'Line 1\nLine 2',
    });
  });

  it('interpolates {{col}}, {{index}}, {{item}} and appends item when no placeholders exist', () => {
    const rendered = renderBatchInstruction(
      'Review #{{index}} file {{file}} for {{issue}}',
      { file: 'src/app.ts', issue: 'null checks' },
      2,
    );
    expect(rendered).toBe('Review #3 file src/app.ts for null checks');

    const appended = renderBatchInstruction('Audit this module:', 'packages/core', 0);
    expect(appended).toContain('Audit this module:');
    expect(appended).toContain('Item #1');
    expect(appended).toContain('packages/core');
  });

  it('enforces bounded concurrency, isolates per-item errors, and writes CSV/JSON output', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mevrel-batch-'));
    let active = 0;
    let peakActive = 0;

    try {
      const summary = await runBatchAgentJob({
        items: ['a', 'b', 'fail-me', 'd', 'e', 'f'],
        instruction: 'Process {{item}}',
        maxConcurrency: 2,
        workDir: tmpDir,
        outputPath: 'out/results.csv',
        runItem: async ({ item }) => {
          active++;
          peakActive = Math.max(peakActive, active);
          await new Promise((r) => setTimeout(r, 15));
          active--;
          if (item === 'fail-me') throw new Error('boom');
          return `done:${String(item)}`;
        },
      });

      expect(peakActive).toBeLessThanOrEqual(2);
      expect(peakActive).toBe(2);
      expect(summary.total).toBe(6);
      expect(summary.completed).toBe(5);
      expect(summary.failed).toBe(1);
      expect(summary.aborted).toBe(0);
      expect(summary.results[2].status).toBe('failed');
      expect(summary.results[2].error).toContain('boom');
      expect(summary.outputPath).toBe(path.join(tmpDir, 'out/results.csv'));

      const csvOut = fs.readFileSync(summary.outputPath!, 'utf8');
      expect(csvOut).toContain('index,id,status,duration_ms,output,error');
      expect(csvOut).toContain('done:a');
      expect(csvOut).toContain('boom');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('respects AbortSignal and runs end-to-end from a CSV file via spawn_agents_batch tool', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mevrel-batch-tool-'));
    try {
      const csvPath = path.join(tmpDir, 'targets.csv');
      fs.writeFileSync(csvPath, 'module,owner\nauth,alice\nbilling,bob\n', 'utf8');

      const tool = createBatchAgentJobsTool({
        workDir: tmpDir,
        runSubagentItem: async ({ prompt }) => `ACK(${prompt})`,
      });

      const report = await tool.function({
        csv_path: 'targets.csv',
        instruction: 'Audit {{module}} owned by {{owner}}',
        max_concurrency: 2,
        output_path: 'report.json',
      });

      expect(report).toContain('2/2 completed, 0 failed');
      expect(report).toContain('ACK(Audit auth owned by alice)');
      expect(report).toContain('ACK(Audit billing owned by bob)');

      const saved = JSON.parse(fs.readFileSync(path.join(tmpDir, 'report.json'), 'utf8'));
      expect(saved.completed).toBe(2);

      // AbortSignal stops queued items before running them
      const controller = new AbortController();
      let started = 0;
      const abortedSummary = await runBatchAgentJob({
        items: ['1', '2', '3', '4'],
        instruction: 'Do {{item}}',
        maxConcurrency: 1,
        abortSignal: controller.signal,
        runItem: async ({ item }) => {
          started++;
          controller.abort();
          return `ok:${String(item)}`;
        },
      });
      expect(started).toBe(1);
      expect(abortedSummary.completed).toBe(1);
      expect(abortedSummary.aborted).toBe(3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exposes spawn_agents_batch and unlockTogether in agentPack for both work and code modes', () => {
    expect(agentPack.unlockTogether).toBe(true);
    expect(agentPack.modes).toEqual(['work', 'code']);
    expect(agentPack.toolNames).toContain('spawn_agents_batch');
    expect(agentPack.toolNames).toContain('send_message');
    expect(agentPack.toolNames).toContain('list_agents');
    expect(agentPack.toolNames).toContain('stop_agent');
  });
});
