import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Tool } from '@mevrel/kernel/types/index.js';
import { createContextualResult } from '@mevrel/kernel/core/types/toolResult.js';
import { headlessLspManager } from './headlessLsp.js';
import { parseTsSymbolsAst } from '../analysis/tsAstExtractor.js';

interface CreateLspQueryToolDeps {
  resolveWorkspacePath: (requestedPath?: string) => string;
  getWorkspaceRoot: () => string;
}

const TS_LIKE_EXT = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

/**
 * Zero-install fallback for TypeScript/JavaScript files when `typescript-language-server`
 * is not installed on the user's machine: uses the local TypeScript Compiler API AST
 * for `symbols` so `lsp_query` still returns compiler-accurate symbols out of the box.
 */
function tryTypeScriptAstFallback(action: string, absPath: string): string | null {
  if (!TS_LIKE_EXT.test(absPath) || !fs.existsSync(absPath)) return null;
  if (action !== 'symbols') return null;
  const content = fs.readFileSync(absPath, 'utf8');
  const syms = parseTsSymbolsAst(content, absPath);
  if (!syms) return null;
  const rows: string[] = [];
  for (const s of syms.slice(0, 80)) {
    rows.push(`${s.kind} ${s.name} (L${s.startLine}-${s.endLine})${s.signature ? ` — ${s.signature}` : ''}`);
    if (s.children) {
      for (const c of s.children.slice(0, 20)) {
        rows.push(`  .${c.kind} ${c.name} (L${c.startLine}-${c.endLine})`);
      }
    }
  }
  const body = rows.length
    ? `${rows.join('\n')}\n\n(Note: powered by built-in TypeScript AST fallback — install typescript-language-server for cross-file definition/references/hover)`
    : 'No symbols found (TypeScript AST fallback).';
  return JSON.stringify(
    createContextualResult('lsp_query', 'success', `${syms.length} symbol(s) [ts-ast fallback]`, body),
  );
}

export function createLspQueryTool({ resolveWorkspacePath, getWorkspaceRoot }: CreateLspQueryToolDeps): Tool {
  return {
    name: 'lsp_query',
    description:
      'Compiler-accurate code intelligence via Headless LSP (auto-detects typescript-language-server, pyright, rust-analyzer, gopls, sourcekit-lsp; includes built-in TypeScript AST fallback for symbols). ' +
      'Supports goto definition, find references, hover type info, document symbols, and live file diagnostics without running a full build.',
    isReadOnly: true,
    parallelSafety: 'safe',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['definition', 'references', 'hover', 'symbols', 'diagnostics'],
          description: 'LSP operation to execute',
        },
        file_path: {
          type: 'string',
          description: 'Target source file path',
        },
        line: {
          type: 'number',
          description: '1-based line number (required for definition, references, hover)',
        },
        character: {
          type: 'number',
          description: '1-based column number (default: 1)',
        },
      },
      required: ['action', 'file_path'],
    },
    async function(args: any) {
      const action = String(args?.action ?? '');
      const filePath = String(args?.file_path ?? '');
      if (!filePath) {
        return JSON.stringify(createContextualResult('lsp_query', 'error', 'file_path is required', undefined, { error: 'missing_file_path', precondition: true }));
      }
      const absPath = resolveWorkspacePath(filePath);
      const workspace = getWorkspaceRoot();
      const { session, unavailableReason } = await headlessLspManager.getSessionForFile(absPath, workspace);
      if (!session) {
        const astFallback = tryTypeScriptAstFallback(action, absPath);
        if (astFallback) return astFallback;
        return JSON.stringify(createContextualResult(
          'lsp_query',
          'error',
          'LSP server unavailable',
          `${unavailableReason} Fall back to analyze_code / search_symbol / readfile.`,
          { error: 'lsp_unavailable', precondition: true },
        ));
      }

      const rel = (f: string) => {
        const r = path.relative(workspace, f);
        return r && !r.startsWith('..') ? r : f;
      };
      const line = Math.max(1, Number(args?.line ?? 1));
      const ch = Math.max(1, Number(args?.character ?? 1));

      try {
        switch (action) {
          case 'definition': {
            const locs = await session.definition(absPath, line, ch);
            const content = locs.length
              ? locs.map((l) => `${rel(l.file)}:${l.line}:${l.character}`).join('\n')
              : 'No definition found at that position.';
            return JSON.stringify(createContextualResult('lsp_query', 'success', `${locs.length} definition(s)`, content));
          }
          case 'references': {
            const locs = await session.references(absPath, line, ch);
            const capped = locs.slice(0, 60);
            const content = capped.length
              ? capped.map((l) => `${rel(l.file)}:${l.line}:${l.character}`).join('\n')
                + (locs.length > capped.length ? `\n… (+${locs.length - capped.length} more)` : '')
              : 'No references found.';
            return JSON.stringify(createContextualResult('lsp_query', 'success', `${locs.length} reference(s)`, content));
          }
          case 'hover': {
            const info = await session.hover(absPath, line, ch);
            return JSON.stringify(createContextualResult('lsp_query', 'success', info ? 'hover ok' : 'no hover info', info ?? 'No type/hover info at that position.'));
          }
          case 'symbols': {
            const syms = await session.documentSymbols(absPath);
            const content = syms.slice(0, 80).map((s) => `${s.name} (L${s.line}-${s.endLine})`).join('\n') || 'No symbols found.';
            return JSON.stringify(createContextualResult('lsp_query', 'success', `${syms.length} symbol(s)`, content));
          }
          case 'diagnostics': {
            const diags = await session.diagnostics(absPath);
            const content = diags.length
              ? diags.slice(0, 40).map((d) => `[${d.severity}] L${d.line}:${d.character} ${d.message}${d.source ? ` (${d.source})` : ''}`).join('\n')
              : '✓ 0 diagnostics (clean)';
            return JSON.stringify(createContextualResult('lsp_query', 'success', `${diags.length} diagnostic(s)`, content));
          }
          default:
            return JSON.stringify(createContextualResult('lsp_query', 'error', `Unknown action "${action}"`, undefined, { error: 'unknown_action', precondition: true }));
        }
      } catch (err: any) {
        return JSON.stringify(createContextualResult('lsp_query', 'error', 'LSP query failed', err?.message || String(err), { error: err?.message || String(err), precondition: true }));
      }
    },
  };
}
