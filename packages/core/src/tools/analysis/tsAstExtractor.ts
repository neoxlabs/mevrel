/**
 * Real TypeScript/JavaScript AST Extractor (powered by TypeScript Compiler API when present).
 *
 * Loads `typescript` lazily via createRequire so `@mevrel/core` incurs zero phantom package
 * dependency and degrades cleanly if a trimmed bundle omits `typescript`.
 */

import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { SymbolInfo, SymbolKind } from '../smart-read/types.js';

let cachedTs: any | null | undefined = undefined;

function loadTypeScript(): any | null {
  if (cachedTs !== undefined) return cachedTs;
  try {
    const req = createRequire(import.meta.url);
    const modName = 'type' + 'script';
    cachedTs = req(modName);
  } catch {
    cachedTs = null;
  }
  return cachedTs;
}

export function isTypeScriptAstAvailable(): boolean {
  return loadTypeScript() !== null;
}

export interface CodeStructureReport {
  language: string;
  parser: 'ts-ast' | 'heuristic';
  totalLines: number;
  codeLines: number;
  commentLines: number;
  blankLines: number;
  imports: string[];
  exports: string[];
  symbols: Array<{
    name: string;
    kind: string;
    startLine: number;
    endLine: number;
    exported?: boolean;
    members?: string[];
  }>;
  estimatedComplexity: number;
}

function scriptKindFor(ts: any, filePath: string): number {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.tsx': return ts.ScriptKind.TSX;
    case '.jsx': return ts.ScriptKind.JSX;
    case '.js':
    case '.mjs':
    case '.cjs': return ts.ScriptKind.JS;
    default: return ts.ScriptKind.TS;
  }
}

function lineOf(sf: any, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function hasExportModifier(ts: any, node: any): boolean {
  const mods = ts.canHaveModifiers?.(node) ? ts.getModifiers(node) : node.modifiers;
  return Array.isArray(mods) && mods.some((m: any) => m.kind === ts.SyntaxKind.ExportKeyword);
}

function firstJsDocLine(ts: any, node: any): string | undefined {
  const docs = node.jsDoc;
  if (!Array.isArray(docs) || docs.length === 0) return undefined;
  const comment = docs[0]?.comment;
  if (typeof comment === 'string') return comment.split('\n')[0]?.trim();
  if (Array.isArray(comment)) {
    return comment.map((p: any) => p.text ?? '').join('').split('\n')[0]?.trim() || undefined;
  }
  return undefined;
}

/**
 * Parse TS/JS symbols using the real TypeScript AST (exact brace-matched line ranges & nested class members).
 * Returns null if `typescript` is not installed at runtime (caller may fall back to regex parser).
 */
export function parseTsSymbolsAst(content: string, filePath: string): SymbolInfo[] | null {
  const ts = loadTypeScript();
  if (!ts) return null;

  const sf = ts.createSourceFile(
    filePath || 'file.ts',
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(ts, filePath),
  );
  const symbols: SymbolInfo[] = [];

  for (const stmt of sf.statements) {
    const startLine = lineOf(sf, stmt.getStart(sf));
    const endLine = lineOf(sf, stmt.getEnd());
    const docstring = firstJsDocLine(ts, stmt);

    if (ts.isClassDeclaration(stmt) && stmt.name) {
      const className = stmt.name.text;
      const children: SymbolInfo[] = [];
      for (const member of stmt.members) {
        if (!member.name) continue;
        const mName = member.name.getText(sf);
        const mStart = lineOf(sf, member.getStart(sf));
        const mEnd = lineOf(sf, member.getEnd());
        const mKind: SymbolKind =
          ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)
            ? 'method'
            : 'variable';
        children.push({
          name: mName,
          kind: mKind,
          startLine: mStart,
          endLine: mEnd,
          parent: className,
          docstring: firstJsDocLine(ts, member),
        });
      }
      symbols.push({ name: className, kind: 'class', startLine, endLine, children, docstring });
      continue;
    }

    if (ts.isInterfaceDeclaration(stmt)) {
      symbols.push({ name: stmt.name.text, kind: 'interface', startLine, endLine, docstring });
      continue;
    }

    if (ts.isTypeAliasDeclaration(stmt)) {
      symbols.push({ name: stmt.name.text, kind: 'type', startLine, endLine, docstring });
      continue;
    }

    if (ts.isEnumDeclaration(stmt)) {
      symbols.push({ name: stmt.name.text, kind: 'enum', startLine, endLine, docstring });
      continue;
    }

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      symbols.push({ name: stmt.name.text, kind: 'function', startLine, endLine, docstring });
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const init = decl.initializer;
        const isFn = !!init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
        symbols.push({
          name: decl.name.text,
          kind: isFn ? 'function' : 'variable',
          startLine: lineOf(sf, decl.getStart(sf)),
          endLine: lineOf(sf, decl.getEnd()),
          docstring,
        });
      }
    }
  }

  return symbols;
}

/**
 * Deep structural code analysis (AST-powered for TS/JS, accurate multi-language heuristics for Py/Rs/Go/Swift/Java).
 */
export function analyzeCodeStructure(content: string, filePath: string): CodeStructureReport {
  const ext = path.extname(filePath).toLowerCase();
  const lines = content.split('\n');
  const totalLines = lines.length;
  const blankLines = lines.filter((l) => !l.trim()).length;
  const commentLines = lines.filter((l) => /^\s*(\/\/|\/\*|\*|#|--)/.test(l)).length;
  const codeLines = Math.max(0, totalLines - blankLines - commentLines);

  const isTsJs = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(ext);
  const ts = isTsJs ? loadTypeScript() : null;

  if (ts) {
    const sf = ts.createSourceFile(
      filePath || 'file.ts',
      content,
      ts.ScriptTarget.Latest,
      true,
      scriptKindFor(ts, filePath),
    );
    const imports: string[] = [];
    const exports: string[] = [];
    const symbols: CodeStructureReport['symbols'] = [];

    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        imports.push(stmt.moduleSpecifier.text);
        continue;
      }
      if (ts.isExportDeclaration(stmt)) {
        if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
          exports.push(`* from ${stmt.moduleSpecifier.text}`);
        } else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) exports.push(el.name.text);
        }
        continue;
      }
      const startLine = lineOf(sf, stmt.getStart(sf));
      const endLine = lineOf(sf, stmt.getEnd());
      const exported = hasExportModifier(ts, stmt);

      if (ts.isClassDeclaration(stmt) && stmt.name) {
        const members = stmt.members
          .filter((m: any) => m.name && (ts.isMethodDeclaration(m) || ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)))
          .map((m: any) => m.name.getText(sf));
        symbols.push({ name: stmt.name.text, kind: 'class', startLine, endLine, exported, members });
        if (exported) exports.push(stmt.name.text);
      } else if (ts.isInterfaceDeclaration(stmt)) {
        symbols.push({ name: stmt.name.text, kind: 'interface', startLine, endLine, exported });
        if (exported) exports.push(stmt.name.text);
      } else if (ts.isTypeAliasDeclaration(stmt)) {
        symbols.push({ name: stmt.name.text, kind: 'type', startLine, endLine, exported });
        if (exported) exports.push(stmt.name.text);
      } else if (ts.isEnumDeclaration(stmt)) {
        symbols.push({ name: stmt.name.text, kind: 'enum', startLine, endLine, exported });
        if (exported) exports.push(stmt.name.text);
      } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        symbols.push({ name: stmt.name.text, kind: 'function', startLine, endLine, exported });
        if (exported) exports.push(stmt.name.text);
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name)) continue;
          const init = decl.initializer;
          const isFn = !!init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
          if (isFn || exported) {
            symbols.push({
              name: decl.name.text,
              kind: isFn ? 'function' : 'const',
              startLine: lineOf(sf, decl.getStart(sf)),
              endLine: lineOf(sf, decl.getEnd()),
              exported,
            });
            if (exported) exports.push(decl.name.text);
          }
        }
      }
    }

    // Real AST cyclomatic complexity: 1 + decision branches
    let complexity = 1;
    const countBranches = (node: any) => {
      switch (node.kind) {
        case ts.SyntaxKind.IfStatement:
        case ts.SyntaxKind.ForStatement:
        case ts.SyntaxKind.ForInStatement:
        case ts.SyntaxKind.ForOfStatement:
        case ts.SyntaxKind.WhileStatement:
        case ts.SyntaxKind.DoStatement:
        case ts.SyntaxKind.CaseClause:
        case ts.SyntaxKind.CatchClause:
        case ts.SyntaxKind.ConditionalExpression:
          complexity++;
          break;
        case ts.SyntaxKind.BinaryExpression:
          if (
            node.operatorToken?.kind === ts.SyntaxKind.AmpersandAmpersandToken
            || node.operatorToken?.kind === ts.SyntaxKind.BarBarToken
            || node.operatorToken?.kind === ts.SyntaxKind.QuestionQuestionToken
          ) {
            complexity++;
          }
          break;
      }
      ts.forEachChild(node, countBranches);
    };
    ts.forEachChild(sf, countBranches);

    return {
      language: ext.slice(1) || 'ts',
      parser: 'ts-ast',
      totalLines,
      codeLines,
      commentLines,
      blankLines,
      imports,
      exports,
      symbols,
      estimatedComplexity: complexity,
    };
  }

  // Multi-language heuristic analyzer for Python / Rust / Go / Swift / Java / etc.
  const imports: string[] = [];
  const exports: string[] = [];
  const symbols: CodeStructureReport['symbols'] = [];
  let complexity = 1;
  const branchRe = /\b(if|elif|else if|for|while|match|switch|case|catch)\b|&&|\|\|/g;

  lines.forEach((raw, idx) => {
    const line = raw.trim();
    const ln = idx + 1;
    if (!line || /^(\/\/|#|\/\*|\*)/.test(line)) return;
    const bm = line.match(branchRe);
    if (bm) complexity += bm.length;

    if (/^(import |from .+ import |use |#include )/.test(line)) {
      imports.push(line.slice(0, 80));
      return;
    }
    const cls = line.match(/^(?:export\s+|pub(?:\([^)]*\))?\s+|public\s+|final\s+|abstract\s+)*(?:class|struct|enum|trait|protocol|interface)\s+([A-Za-z_]\w*)/);
    if (cls) {
      const exported = /^(export|pub|public)\b/.test(line);
      symbols.push({ name: cls[1]!, kind: 'type', startLine: ln, endLine: ln, exported });
      if (exported) exports.push(cls[1]!);
      return;
    }
    const fn = line.match(/^(?:export\s+|pub(?:\([^)]*\))?\s+|public\s+|async\s+|static\s+)*(?:def|fn|func|function)\s+([A-Za-z_]\w*)/);
    if (fn) {
      const exported = /^(export|pub|public)\b/.test(line);
      symbols.push({ name: fn[1]!, kind: 'function', startLine: ln, endLine: ln, exported });
      if (exported) exports.push(fn[1]!);
    }
  });

  return {
    language: ext.slice(1) || 'text',
    parser: 'heuristic',
    totalLines,
    codeLines,
    commentLines,
    blankLines,
    imports,
    exports,
    symbols,
    estimatedComplexity: complexity,
  };
}
