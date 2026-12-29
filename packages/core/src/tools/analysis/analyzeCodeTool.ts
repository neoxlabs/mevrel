import fs from 'fs/promises';
import type { Tool } from '@mevrel/kernel/types/index.js';
import { markToolFailure as fail } from '@mevrel/kernel/core/types/toolResult.js';
import { analyzeCodeStructure } from './tsAstExtractor.js';

type CreateAnalyzeCodeToolDeps = {
  resolveWorkspacePath: (requestedPath?: string) => string;
};

export function createAnalyzeCodeTool({ resolveWorkspacePath }: CreateAnalyzeCodeToolDeps): Tool {
  return {
    name: 'analyze_code',
    description: 'Analyze code file AST structure: imports, exports, classes/methods, interfaces/types, functions with exact line ranges, and cyclomatic complexity.',
    isReadOnly: true,
    parallelSafety: 'safe',
    parameters: {
      type: 'object',
      properties: {
        file_path: {
          type: 'string',
          description: 'Path to code file',
        },
      },
      required: ['file_path'],
    },
    async function({ file_path }) {
      try {
        const absPath = resolveWorkspacePath(file_path);
        const content = await fs.readFile(absPath, 'utf-8');
        const report = analyzeCodeStructure(content, absPath);

        const out: string[] = [
          `✓ 代码结构分析 (${report.language} · ${report.parser}): ${file_path}`,
          `统计: ${report.totalLines} 行 (代码 ${report.codeLines} / 注释 ${report.commentLines} / 空行 ${report.blankLines}) · 圈复杂度≈${report.estimatedComplexity}`,
        ];

        if (report.imports.length > 0) {
          out.push(`\n导入 (${report.imports.length}): ${report.imports.slice(0, 12).join(', ')}${report.imports.length > 12 ? ` … (+${report.imports.length - 12})` : ''}`);
        }
        if (report.exports.length > 0) {
          out.push(`导出 (${report.exports.length}): ${report.exports.slice(0, 16).join(', ')}${report.exports.length > 16 ? ` … (+${report.exports.length - 16})` : ''}`);
        }

        if (report.symbols.length > 0) {
          out.push(`\n符号 (${report.symbols.length}):`);
          for (const sym of report.symbols.slice(0, 40)) {
            const loc = sym.endLine > sym.startLine ? `L${sym.startLine}-${sym.endLine}` : `L${sym.startLine}`;
            const exp = sym.exported ? 'export ' : '';
            const mem = sym.members?.length ? ` { ${sym.members.slice(0, 8).join(', ')}${sym.members.length > 8 ? ', …' : ''} }` : '';
            out.push(`  - [${sym.kind}] ${exp}${sym.name} (${loc})${mem}`);
          }
          if (report.symbols.length > 40) {
            out.push(`  … 还有 ${report.symbols.length - 40} 个符号`);
          }
        }

        return out.join('\n');
      } catch (error: any) {
        return fail(`✗ 分析失败: ${error.message}`);
      }
    },
  };
}
