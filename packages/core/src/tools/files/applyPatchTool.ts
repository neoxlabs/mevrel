
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Tool } from '@mevrel/kernel/types/index.js';
import { ToolCategory } from '@mevrel/kernel/types/permissions.js';
import { createEphemeralResult } from '@mevrel/kernel/core/types/toolResult.js';
import {
  detectPatchFormat,
  parseCodexPatch,
  parseUnifiedDiff,
  validatePatch,
  applyHunksToContent,
  type ParsedPatch,
} from './patch/index.js';

export interface CreateApplyPatchToolDeps {
  resolveWorkspacePath: (requestedPath?: string) => string;
  formatDisplayPath: (absPath: string) => string;
}

export function createApplyPatchTool(deps: CreateApplyPatchToolDeps): Tool {
  return {
    name: 'apply_patch',
    description:
      'Apply a multi-file patch in ONE atomic call. Supports both OpenAI Codex patch format '
      + '(`*** Begin Patch` / `*** Update File:` / `*** Add File:` / `*** Delete File:` / `*** End Patch`) '
      + 'and standard unified diff (`--- a/...` / `+++ b/...`). Validates every hunk in memory before writing any file.',
    timeoutMs: 60_000,
    parameters: {
      type: 'object',
      properties: {
        patch: {
          type: 'string',
          description: 'Full patch text (Codex patch or unified diff format).',
        },
        dry_run: {
          type: 'boolean',
          description: 'Validate and preview patch application without writing files to disk. Default false.',
        },
      },
      required: ['patch'],
    },
    permission: {
      category: ToolCategory.WRITE,
      allowInAskMode: false,
    },
    async function(args: any) {
      const patchText = typeof args?.patch === 'string' ? args.patch : '';
      const dryRun = args?.dry_run === true;
      if (!patchText.trim()) {
        return JSON.stringify(createEphemeralResult('apply_patch', 'error', 'patch must be a non-empty string', {
          error: 'empty_patch',
        }));
      }

      const format = detectPatchFormat(patchText);
      let parsed: ParsedPatch;
      try {
        parsed = format === 'codex' ? parseCodexPatch(patchText) : parseUnifiedDiff(patchText);
      } catch (err: any) {
        return JSON.stringify(createEphemeralResult('apply_patch', 'error', `Failed to parse ${format} patch: ${err?.message || err}`, {
          error: 'patch_parse_error',
        }));
      }

      if (!parsed.files.length) {
        return JSON.stringify(createEphemeralResult('apply_patch', 'error', 'Patch contains no file operations', {
          error: 'empty_patch_files',
        }));
      }

      const workRoot = deps.resolveWorkspacePath('.');
      const validation = validatePatch(parsed, workRoot);
      if (!validation.valid) {
        const msg = validation.errors.map((e) => `${e.filePath ?? '<patch>'}: ${e.message}`).join('\n');
        return JSON.stringify(createEphemeralResult('apply_patch', 'error', `Patch validation failed:\n${msg}`, {
          error: 'patch_validation_failed',
          metadata: { errors: validation.errors },
        }));
      }

      // Stage all file mutations in memory first (atomic pre-flight)
      const plannedWrites: Array<{ absPath: string; displayPath: string; action: string; content?: string; moveTo?: string }> = [];
      for (const fp of parsed.files) {
        const absPath = deps.resolveWorkspacePath(fp.filePath);
        const displayPath = deps.formatDisplayPath(absPath);

        if (fp.action === 'delete') {
          plannedWrites.push({ absPath, displayPath, action: 'delete' });
          continue;
        }
        if (fp.action === 'add') {
          const newContent = fp.newContent ?? fp.hunks.flatMap((h) => h.addLines).join('\n');
          plannedWrites.push({ absPath, displayPath, action: 'add', content: newContent });
          continue;
        }
        const existing = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
        const applied = applyHunksToContent(existing, fp.hunks);
        const failedResults = applied.results.filter((r) => !r.success);
        if (failedResults.length > 0) {
          const failedHunks = failedResults.map((r) => r.error || 'hunk mismatch').join('; ');
          return JSON.stringify(createEphemeralResult(
            'apply_patch',
            'error',
            `Failed to apply hunks to ${displayPath}: ${failedHunks} (no files were modified)`,
            { error: 'hunk_apply_failed', file_path: displayPath },
          ));
        }
        plannedWrites.push({
          absPath,
          displayPath,
          action: fp.moveTo ? 'move' : 'update',
          content: applied.newContent,
          moveTo: fp.moveTo ? deps.resolveWorkspacePath(fp.moveTo) : undefined,
        });
      }

      if (!dryRun) {
        for (const w of plannedWrites) {
          if (w.action === 'delete') {
            if (fs.existsSync(w.absPath)) fs.unlinkSync(w.absPath);
            continue;
          }
          const target = w.moveTo || w.absPath;
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, w.content ?? '', 'utf8');
          if (w.moveTo && w.moveTo !== w.absPath && fs.existsSync(w.absPath)) {
            fs.unlinkSync(w.absPath);
          }
        }
      }

      const lines = plannedWrites.map((w) => `${w.action.toUpperCase()} ${w.displayPath}`);
      return JSON.stringify(createEphemeralResult(
        'apply_patch',
        'success',
        `${dryRun ? '[dry-run] ' : ''}Applied ${format} patch across ${plannedWrites.length} file(s):\n${lines.join('\n')}`,
        {
          file_path: plannedWrites[0]?.displayPath,
          metadata: { format, dryRun, files: plannedWrites.map((w) => ({ path: w.displayPath, action: w.action })) },
        },
      ));
    },
  };
}
