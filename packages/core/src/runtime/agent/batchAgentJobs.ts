/**
 * Multi-Agent Batch Jobs (`spawn_agents_batch` — Codex `agent_jobs` / `spawn_agents_on_csv` parity)
 *
 * Fans out a structured list of items (inline array OR CSV file) across a bounded
 * pool of parallel subagents, renders per-item prompts via `{{col}}` / `{{item}}`
 * placeholders, isolates errors/timeouts per item, supports AbortSignal cancellation,
 * and optionally writes aggregated JSON or CSV output to disk.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Tool } from '@mevrel/kernel/types/index.js';
import { getMaxConcurrentAgents } from './backgroundAgent.js';

export type BatchItemInput = string | Record<string, unknown>;

export interface BatchItemResult {
  index: number;
  id: string;
  input: BatchItemInput;
  status: 'completed' | 'failed' | 'aborted';
  output?: string;
  error?: string;
  durationMs: number;
}

export interface BatchJobSummary {
  total: number;
  completed: number;
  failed: number;
  aborted: number;
  concurrency: number;
  durationMs: number;
  outputPath?: string;
  results: BatchItemResult[];
}

export interface RunBatchItemParams {
  index: number;
  id: string;
  item: BatchItemInput;
  prompt: string;
  description: string;
  agentType?: string;
  model?: string;
  useWorktree?: boolean;
  signal?: AbortSignal;
}

export interface RunBatchJobOptions {
  items: BatchItemInput[];
  instruction: string;
  maxConcurrency?: number;
  maxItems?: number;
  agentType?: string;
  model?: string;
  useWorktree?: boolean;
  itemTimeoutMs?: number;
  abortSignal?: AbortSignal;
  outputPath?: string;
  workDir?: string;
  runItem: (params: RunBatchItemParams) => Promise<string>;
}

const DEFAULT_MAX_ITEMS = 200;
const MAX_CONCURRENCY_CAP = 16;

/**
 * RFC-4180 compliant zero-dependency CSV parser.
 * Handles quoted values, escaped double-quotes (`""`), commas and newlines inside quotes,
 * UTF-8 BOM, and CRLF/LF line endings.
 */
export function parseCsvRecords(rawText: string): Array<Record<string, string>> {
  const text = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!text.trim()) return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const nonEmptyRows = rows.filter((r) => r.some((cell) => cell.trim() !== ''));
  if (nonEmptyRows.length < 2) return [];

  const headers = nonEmptyRows[0].map((h, idx) => h.trim() || `col_${idx + 1}`);
  const records: Array<Record<string, string>> = [];

  for (let r = 1; r < nonEmptyRows.length; r++) {
    const cells = nonEmptyRows[r];
    const record: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      record[headers[c]] = (cells[c] ?? '').trim();
    }
    records.push(record);
  }

  return records;
}

function escapeCsvCell(value: unknown): string {
  const s = value === undefined || value === null
    ? ''
    : typeof value === 'string'
      ? value
      : JSON.stringify(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function formatBatchResultsCsv(results: BatchItemResult[]): string {
  const header = ['index', 'id', 'status', 'duration_ms', 'output', 'error'].join(',');
  const lines = results.map((r) =>
    [
      r.index + 1,
      r.id,
      r.status,
      r.durationMs,
      r.output ?? '',
      r.error ?? '',
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return [header, ...lines].join('\n') + '\n';
}

function deriveItemId(item: BatchItemInput, index: number): string {
  if (typeof item === 'string') {
    const compact = item.trim().slice(0, 32).replace(/\s+/g, ' ');
    return compact || `item-${index + 1}`;
  }
  const candidate = item.id ?? item.name ?? item.file ?? item.path ?? item.key ?? item.title;
  if (typeof candidate === 'string' && candidate.trim()) {
    return candidate.trim().slice(0, 48);
  }
  if (typeof candidate === 'number') {
    return String(candidate);
  }
  return `item-${index + 1}`;
}

/**
 * Render per-item prompt from an instruction template.
 * Supports `{{item}}`, `{{index}}` (1-based), and `{{fieldName}}` for object items.
 * If the template has no placeholders, appends the serialized item automatically.
 */
export function renderBatchInstruction(
  template: string,
  item: BatchItemInput,
  index: number,
): string {
  const serialized = typeof item === 'string' ? item : JSON.stringify(item, null, 2);
  let substituted = false;

  const rendered = template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, token: string) => {
    if (token === 'item') {
      substituted = true;
      return serialized;
    }
    if (token === 'index') {
      substituted = true;
      return String(index + 1);
    }
    if (item && typeof item === 'object' && token in item) {
      substituted = true;
      const val = (item as Record<string, unknown>)[token];
      return val === undefined || val === null
        ? ''
        : typeof val === 'string'
          ? val
          : JSON.stringify(val);
    }
    return match;
  });

  if (substituted) return rendered;
  return `${rendered.trim()}\n\n--- Item #${index + 1} ---\n${serialized}`;
}

async function runWithOptionalTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Batch item timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function resolveSafePath(targetPath: string, workDir: string): string {
  return path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(workDir, targetPath);
}

/**
 * Execute a bounded-concurrency multi-agent batch job over structured items.
 */
export async function runBatchAgentJob(
  options: RunBatchJobOptions,
): Promise<BatchJobSummary> {
  const startedAt = Date.now();
  const maxItems = options.maxItems ?? DEFAULT_MAX_ITEMS;
  if (options.items.length > maxItems) {
    throw new Error(
      `Batch job has ${options.items.length} items, exceeding safety limit (${maxItems}). Split into smaller batches or filter the input first.`,
    );
  }

  const total = options.items.length;
  const requestedConcurrency = options.maxConcurrency ?? Math.min(6, Math.max(1, getMaxConcurrentAgents()));
  const concurrency = Math.max(1, Math.min(MAX_CONCURRENCY_CAP, Math.floor(requestedConcurrency), Math.max(1, total)));
  const results: BatchItemResult[] = new Array(total);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const idx = cursor++;
      if (idx >= total) return;

      const item = options.items[idx];
      const id = deriveItemId(item, idx);
      const itemStart = Date.now();

      if (options.abortSignal?.aborted) {
        results[idx] = {
          index: idx,
          id,
          input: item,
          status: 'aborted',
          error: 'Aborted before execution',
          durationMs: 0,
        };
        continue;
      }

      const prompt = renderBatchInstruction(options.instruction, item, idx);
      const description = `Batch [${idx + 1}/${total}]: ${id}`.slice(0, 64);

      try {
        const output = await runWithOptionalTimeout(
          options.runItem({
            index: idx,
            id,
            item,
            prompt,
            description,
            agentType: options.agentType,
            model: options.model,
            useWorktree: options.useWorktree,
            signal: options.abortSignal,
          }),
          options.itemTimeoutMs ?? 0,
        );
        results[idx] = {
          index: idx,
          id,
          input: item,
          status: 'completed',
          output,
          durationMs: Date.now() - itemStart,
        };
      } catch (err) {
        const isAborted = options.abortSignal?.aborted === true;
        results[idx] = {
          index: idx,
          id,
          input: item,
          status: isAborted ? 'aborted' : 'failed',
          error: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - itemStart,
        };
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const completed = results.filter((r) => r.status === 'completed').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const aborted = results.filter((r) => r.status === 'aborted').length;

  let savedOutputPath: string | undefined;
  if (options.outputPath && options.workDir) {
    const resolvedOut = resolveSafePath(options.outputPath, options.workDir);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    if (resolvedOut.toLowerCase().endsWith('.csv')) {
      fs.writeFileSync(resolvedOut, formatBatchResultsCsv(results), 'utf8');
    } else {
      fs.writeFileSync(
        resolvedOut,
        JSON.stringify(
          {
            total,
            completed,
            failed,
            aborted,
            concurrency,
            durationMs: Date.now() - startedAt,
            results,
          },
          null,
          2,
        ),
        'utf8',
      );
    }
    savedOutputPath = resolvedOut;
  }

  return {
    total,
    completed,
    failed,
    aborted,
    concurrency,
    durationMs: Date.now() - startedAt,
    outputPath: savedOutputPath,
    results,
  };
}

export function formatBatchJobReport(summary: BatchJobSummary): string {
  const lines: string[] = [
    `Batch job finished: ${summary.completed}/${summary.total} completed, ${summary.failed} failed, ${summary.aborted} aborted (concurrency=${summary.concurrency}, ${summary.durationMs}ms).`,
  ];
  if (summary.outputPath) {
    lines.push(`Full results written to: ${summary.outputPath}`);
  }
  lines.push('');

  const previewLimit = 30;
  for (const r of summary.results.slice(0, previewLimit)) {
    const snippet = r.status === 'completed'
      ? (r.output ?? '').replace(/\s+/g, ' ').trim().slice(0, 220)
      : `ERROR: ${(r.error ?? 'unknown').slice(0, 200)}`;
    lines.push(`- [#${r.index + 1} ${r.id}] (${r.status}, ${r.durationMs}ms): ${snippet}`);
  }
  if (summary.results.length > previewLimit) {
    lines.push(`… (${summary.results.length - previewLimit} more items omitted from summary; use output_path to save all rows)`);
  }
  return lines.join('\n');
}

export interface CreateBatchAgentJobsToolOptions {
  workDir: string;
  abortSignal?: AbortSignal;
  defaultConcurrency?: number;
  runSubagentItem: (params: RunBatchItemParams) => Promise<string>;
}

/**
 * Create the `spawn_agents_batch` tool for bounded parallel fan-out across
 * an inline list of items or a CSV file.
 */
export function createBatchAgentJobsTool(options: CreateBatchAgentJobsToolOptions): Tool {
  return {
    name: 'spawn_agents_batch',
    description:
      'Fan out a repeatable task across many items in parallel using a bounded subagent worker pool (Codex agent_jobs / CSV batch parity). ' +
      'Provide EITHER `items` (array of strings/objects) OR `csv_path` (path to a .csv file where each row is an item), plus an `instruction` template using `{{item}}`, `{{index}}`, or `{{column_name}}` placeholders. ' +
      'Optionally pass `output_path` (.json or .csv) to persist aggregated results. Ideal for auditing many files, migrating modules, reviewing PRs/issues, or processing tabular datasets in parallel.',
    parameters: {
      type: 'object',
      properties: {
        instruction: {
          type: 'string',
          description: 'Task prompt template executed for each item. Supports {{item}}, {{index}}, and {{column_name}} placeholders.',
        },
        items: {
          type: 'array',
          description: 'Inline list of items (strings or JSON objects) to process in parallel. Provide either items or csv_path.',
          items: {
            anyOf: [{ type: 'string' }, { type: 'object' }],
          },
        },
        csv_path: {
          type: 'string',
          description: 'Path to a CSV file (relative to workspace or absolute). Each row becomes an item object keyed by header columns.',
        },
        agent_type: {
          type: 'string',
          description: 'Optional subagent focus type (e.g. "explore", "code", "shell", "research", "verify").',
        },
        model: {
          type: 'string',
          description: 'Optional model ID/alias for batch workers (inherits default if omitted).',
        },
        max_concurrency: {
          type: 'number',
          description: 'Max concurrent subagent workers (1-16, default 6).',
        },
        output_path: {
          type: 'string',
          description: 'Optional output file path (.json or .csv) to write all aggregated per-item results.',
        },
        item_timeout_ms: {
          type: 'number',
          description: 'Optional per-item timeout in milliseconds (0 = no hard timeout).',
        },
        use_worktree: {
          type: 'boolean',
          description: 'Set true to run each worker in an isolated git worktree.',
        },
      },
      required: ['instruction'],
    },
    function: async (args: Record<string, any>) => {
      const instruction = typeof args?.instruction === 'string' ? args.instruction.trim() : '';
      if (!instruction) {
        return '[ERROR] spawn_agents_batch requires a non-empty `instruction` template.';
      }

      let items: BatchItemInput[] = [];
      if (Array.isArray(args?.items) && args.items.length > 0) {
        items = args.items.filter((x) => x !== undefined && x !== null);
      } else if (typeof args?.csv_path === 'string' && args.csv_path.trim()) {
        const resolvedCsv = resolveSafePath(args.csv_path.trim(), options.workDir);
        if (!fs.existsSync(resolvedCsv)) {
          return `[ERROR] CSV file not found: ${resolvedCsv}`;
        }
        const raw = fs.readFileSync(resolvedCsv, 'utf8');
        items = parseCsvRecords(raw);
      } else {
        return '[ERROR] spawn_agents_batch requires either a non-empty `items` array or a `csv_path`.';
      }

      if (items.length === 0) {
        return '[ERROR] No items found to process (empty items list or CSV with no data rows).';
      }

      try {
        const summary = await runBatchAgentJob({
          items,
          instruction,
          maxConcurrency: typeof args.max_concurrency === 'number'
            ? args.max_concurrency
            : options.defaultConcurrency,
          agentType: typeof args.agent_type === 'string' ? args.agent_type : undefined,
          model: typeof args.model === 'string' ? args.model : undefined,
          useWorktree: args.use_worktree === true,
          itemTimeoutMs: typeof args.item_timeout_ms === 'number' ? args.item_timeout_ms : 0,
          abortSignal: options.abortSignal,
          outputPath: typeof args.output_path === 'string' ? args.output_path : undefined,
          workDir: options.workDir,
          runItem: options.runSubagentItem,
        });
        return formatBatchJobReport(summary);
      } catch (err) {
        return `[ERROR] Batch job failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    },
  };
}
