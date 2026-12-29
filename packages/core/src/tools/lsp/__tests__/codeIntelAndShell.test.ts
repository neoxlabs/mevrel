import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import {
  analyzeCodeStructure,
  parseTsSymbolsAst,
  isTypeScriptAstAvailable,
} from '../../analysis/tsAstExtractor.js';
import {
  encodeLspFrame,
  LspFrameParser,
  detectLspSpecForFile,
} from '../headlessLsp.js';
import { createLspQueryTool } from '../lspTool.js';
import { buildShellInvocation } from '../../shell/shellInvocation.js';

describe('Real TypeScript Compiler API AST Extractor', () => {
  const sampleTs = `
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export interface UserRecord {
  id: string;
  name: string;
}

export type Role = 'admin' | 'member';

/** Service for user lookups */
export class UserService {
  private cache = new Map<string, UserRecord>();

  async findById(id: string): Promise<UserRecord | null> {
    if (!id) return null;
    return this.cache.get(id) ?? null;
  }
}

export const formatUser = (u: UserRecord) => u.name || u.id;
`;

  it('parses real AST symbols with exact class members, interfaces, types, and arrow functions', () => {
    expect(isTypeScriptAstAvailable()).toBe(true);
    const syms = parseTsSymbolsAst(sampleTs, 'userService.ts');
    expect(syms).not.toBeNull();
    const names = syms!.map((s) => `${s.kind}:${s.name}`);
    expect(names).toContain('interface:UserRecord');
    expect(names).toContain('type:Role');
    expect(names).toContain('class:UserService');
    expect(names).toContain('function:formatUser');

    const cls = syms!.find((s) => s.name === 'UserService')!;
    expect(cls.docstring).toContain('Service for user lookups');
    expect(cls.children?.some((m) => m.name === 'findById' && m.kind === 'method')).toBe(true);
    expect(cls.endLine).toBeGreaterThan(cls.startLine);
  });

  it('produces rich structural code report with imports, exports, and cyclomatic complexity', () => {
    const report = analyzeCodeStructure(sampleTs, 'userService.ts');
    expect(report.parser).toBe('ts-ast');
    expect(report.imports).toEqual(['node:fs/promises', 'node:path']);
    expect(report.exports).toContain('UserRecord');
    expect(report.exports).toContain('UserService');
    expect(report.exports).toContain('formatUser');
    expect(report.estimatedComplexity).toBeGreaterThanOrEqual(4); // if + ?? + || + base 1
  });
});

describe('Headless LSP JSON-RPC Frame Codec & Spec Detection', () => {
  it('encodes and incrementally decodes fragmented Content-Length frames', () => {
    const msg1 = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { rootUri: 'file:///repo' } };
    const msg2 = { jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///a.ts', diagnostics: [{ message: '中文报错' }] } };
    const combined = Buffer.concat([encodeLspFrame(msg1), encodeLspFrame(msg2)]);

    const parser = new LspFrameParser();
    const received: unknown[] = [];
    // Feed in awkward 7-byte chunks to verify UTF-8 byte-length framing
    for (let i = 0; i < combined.length; i += 7) {
      received.push(...parser.push(combined.subarray(i, i + 7)));
    }
    expect(received).toEqual([msg1, msg2]);
  });

  it('detects built-in LSP specs by file extension', () => {
    expect(detectLspSpecForFile('/repo/app.tsx')?.command).toBe('typescript-language-server');
    expect(detectLspSpecForFile('/repo/main.py')?.command).toBe('pyright-langserver');
    expect(detectLspSpecForFile('/repo/lib.rs')?.command).toBe('rust-analyzer');
    expect(detectLspSpecForFile('/repo/main.go')?.command).toBe('gopls');
    expect(detectLspSpecForFile('/repo/App.swift')?.command).toBe('sourcekit-lsp');
    expect(detectLspSpecForFile('/repo/notes.txt')).toBeNull();
  });

  it('lsp_query symbols succeeds out of the box via TypeScript AST fallback even without typescript-language-server', async () => {
    const repoRoot = process.cwd();
    const tool = createLspQueryTool({
      resolveWorkspacePath: (p) => path.resolve(repoRoot, p || ''),
      getWorkspaceRoot: () => repoRoot,
    });
    const raw = await tool.function({
      action: 'symbols',
      file_path: 'packages/core/src/tools/video/videoContactSheet.ts',
    });
    const parsed = JSON.parse(String(raw));
    expect(parsed.status).toBe('success');
    expect(parsed.content).toContain('readVideoContactSheet');
    expect(parsed.content).toContain('isVideoFile');
  });
});

describe('Shell Env Snapshot Fast-Path (-c vs -lc)', () => {
  it('uses -lc by default and switches to fast -c when envSnapshotReady=true on Unix', () => {
    if (process.platform === 'win32') return;
    const def = buildShellInvocation('echo hi');
    expect(def.args[0]).toBe('-lc');

    const fast = buildShellInvocation('echo hi', undefined, { envSnapshotReady: true });
    expect(fast.args[0]).toBe('-c');
  });
});
