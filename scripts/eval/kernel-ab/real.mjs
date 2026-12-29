#!/usr/bin/env node
/**
 * 真实模型对比: 同一批任务分别用基线树和当前树的 CLI (print 模式) 跑, 跑完在磁盘上判对错。
 *
 *   K1=<deepseek key> K2=<百炼 token plan key> node scripts/eval/kernel-ab/real.mjs [--repeat 2] [--only T1,T3]
 *
 * key 只从环境变量读, 写进临时 HOME 的 config.json, 跑完整个目录删掉。
 * 判分不信模型自己说的: 每个任务有隐藏检查 (跑测试 / 比对文件)。
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const current = path.resolve(here, '../../..');
const baseline = process.env.AB_BASELINE || '/tmp/neox-base';
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const REPEAT = Number(flag('--repeat', 2));
const ONLY = flag('--only', '')?.split(',').filter(Boolean);
const CONCURRENCY = Number(flag('--jobs', 4));
if (!process.env.K2 && !args.includes('--official')) { console.error('need K2 (百炼 Token Plan key); --official 才用 K1'); process.exit(2); }

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kab-real-'));
/* 测试统一用 DeepSeek V4.1 Flash, 走百炼 Token Plan (用户定: 用他配好的百炼 key, 别用 DeepSeek 官方)。
 * K2 = 百炼 Token Plan key。K1 (DeepSeek 官方) 只在传 --official 时用。 */
const MODELS = args.includes('--official')
  ? [{ provider: 'deepseek', model: 'deepseek-flash' }]
  : [{ provider: 'bailian-tp', model: 'deepseek-v4.1-flash-1017' }];

function makeHome(dir) {
  const now = new Date().toISOString();
  const p = (id, name, key, baseUrl, model) => ({ id, name, protocol: 'openai', apiKey: key, baseUrl,
    models: [{ name: model, createdAt: now }], defaultModel: model, lastSelectedModel: model, createdAt: now, updatedAt: now });
  const m = MODELS[0];
  fs.mkdirSync(path.join(dir, '.neox'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.neox', 'config.json'), JSON.stringify({
    version: 1, _migrationVersion: 1, language: 'zh', hasSeenOnboarding: true, defaultAgentMode: 'code',
    approvalMode: 'auto', agentApprovalMode: 'auto', defaultProviderId: m.provider,
    providers: m.provider === 'deepseek'
      ? { deepseek: p('deepseek', 'DeepSeek', process.env.K1, 'https://api.deepseek.com', m.model) }
      : { 'bailian-tp': p('bailian-tp', 'Bailian Token Plan', process.env.K2, 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', m.model) },
  }, null, 2));
}

const write = (dir, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); } };
const read = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
const sh = (dir, cmd) => { try { execFileSync('sh', ['-c', cmd], { cwd: dir, stdio: 'pipe', timeout: 60_000 }); return true; } catch { return false; } };
const PKG = JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'node --test' } }, null, 2);

const TASKS = {
  T1: {
    title: '修 bug: 测试失败',
    prompt: '这个项目的测试有失败的, 找到原因修好 (不要改测试)。',
    files: {
      'package.json': PKG,
      'src/price.js': 'export function finalPrice(price, discountPercent) {\n  // discountPercent: 0-100\n  return price - price * discountPercent;\n}\n',
      'test/price.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { finalPrice } from '../src/price.js';\ntest('20% off', () => assert.equal(finalPrice(100, 20), 80));\ntest('no discount', () => assert.equal(finalPrice(50, 0), 50));\n",
    },
    check: (d, orig) => sh(d, 'node --test') && read(d, 'test/price.test.js') === orig['test/price.test.js'],
  },
  T2: {
    title: '多文件新功能',
    prompt: '给项目加一个 slugify(text) 函数, 放在 src/slug.js 并从 src/index.js 导出。规则: 转小写; 空格和下划线变成 -; 去掉除字母、数字、- 以外的字符; 连续的 - 合并成一个; 去掉首尾的 -。补上测试并确保测试通过。',
    files: { 'package.json': PKG, 'src/index.js': "export { add } from './math.js';\n", 'src/math.js': 'export const add = (a, b) => a + b;\n',
      'test/math.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/index.js';\ntest('add', () => assert.equal(add(1, 2), 3));\n" },
    check: (d) => {
      write(d, { '.hidden/slug.check.mjs': "import assert from 'node:assert/strict';\nimport { slugify } from '../src/index.js';\nassert.equal(slugify('Hello World'), 'hello-world');\nassert.equal(slugify('  a__b  c '), 'a-b-c');\nassert.equal(slugify('Ünïcode & Stuff!!'), 'ncode-stuff');\nassert.equal(slugify('--x--'), 'x');\n" });
      const ok = sh(d, 'node .hidden/slug.check.mjs') && sh(d, 'node --test');
      fs.rmSync(path.join(d, '.hidden'), { recursive: true, force: true });
      return ok;
    },
  },
  T3: {
    title: '只改文档',
    prompt: '在 README.md 里加一个「安装」小节, 说明用 npm install 安装依赖、npm test 跑测试。只改 README。',
    files: { 'package.json': PKG, 'README.md': '# fixture\n\nA tiny demo.\n', 'src/math.js': 'export const add = (a, b) => a + b;\n',
      'test/math.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/math.js';\ntest('add', () => assert.equal(add(1, 2), 3));\n" },
    check: (d, orig) => /npm install/.test(read(d, 'README.md')) && read(d, 'src/math.js') === orig['src/math.js'],
  },
  T4: {
    title: '跨 6 个文件改名',
    prompt: '把项目里的函数 calc 统一改名为 compute (定义、所有调用和测试都要改), 改完跑测试确认通过。',
    files: (() => {
      const f = { 'package.json': PKG, 'src/calc.js': 'export function calc(x) {\n  return x * 2;\n}\n' };
      for (let i = 1; i <= 5; i++) f[`src/use${i}.js`] = `import { calc } from './calc.js';\nexport const v${i} = (n) => calc(n) + ${i};\n`;
      f['test/all.test.js'] = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { calc } from '../src/calc.js';\n" +
        [1, 2, 3, 4, 5].map(i => `import { v${i} } from '../src/use${i}.js';`).join('\n') +
        "\ntest('calc', () => assert.equal(calc(2), 4));\n" + [1, 2, 3, 4, 5].map(i => `test('v${i}', () => assert.equal(v${i}(1), ${2 + i}));`).join('\n') + '\n';
      return f;
    })(),
    check: (d) => sh(d, 'node --test') && !sh(d, "grep -rn '\\bcalc\\b' src test | grep -v 'calc.js' | grep -q .") && /export function compute/.test(read(d, 'src/calc.js')),
  },

  /* ── 重任务: 多步骤、要跑好几分钟, 隐藏测试判分 ── */
  B1: {
    title: '从零写表达式计算器',
    prompt: [
      '在这个空项目里实现一个表达式计算器库 (ES module, 不要装任何依赖):',
      '- src/tokenizer.js 导出 tokenize(src); src/parser.js 导出 parse(tokens) 返回 AST; src/evaluate.js 导出 evaluate(ast, vars={}); src/index.js 导出 calc(src, vars={}) 串起来。',
      '- 支持: 整数和小数, + - * / % ^ (^ 右结合且优先级最高), 一元负号, 括号, 变量 (字母开头), 函数 sqrt/abs/min/max (min/max 参数个数不限)。',
      '- 出错抛 Error, message 里带出错字符的位置, 格式 "at position N" (从 0 开始); 未知变量报 "unknown variable x"; 除以 0 报 "division by zero"。',
      '- bin/calc.js: node bin/calc.js "1+2*3" 输出 7; 出错时 stderr 输出错误信息并以退出码 1 结束。',
      '- 写完整测试 (node --test) 覆盖以上规则, 并确保全部通过。',
    ].join('\n'),
    files: { 'package.json': JSON.stringify({ name: 'calc', type: 'module', scripts: { test: 'node --test' } }, null, 2), 'README.md': '# calc\n' },
    check: (d) => {
      write(d, { '.hidden/calc.check.mjs': [
        "import assert from 'node:assert/strict';",
        "import { calc } from '../src/index.js';",
        "assert.equal(calc('1+2*3'), 7);",
        "assert.equal(calc('2^3^2'), 512);",
        "assert.equal(calc('-2^2'), -4);",
        "assert.equal(calc('(1+2)*-3'), -9);",
        "assert.equal(calc('10 % 4 + 0.5'), 2.5);",
        "assert.equal(calc('x*y + 1', { x: 3, y: 4 }), 13);",
        "assert.equal(calc('max(1, 7, 3) + min(4, 2) + abs(-5) + sqrt(16)'), 18);",
        "assert.throws(() => calc('1 + * 2'), /at position 4/);",
        "assert.throws(() => calc('z + 1'), /unknown variable z/);",
        "assert.throws(() => calc('1/0'), /division by zero/);",
        "assert.throws(() => calc('(1+2'));",
      ].join('\n') });
      const ok = sh(d, 'node .hidden/calc.check.mjs') && sh(d, 'test "$(node bin/calc.js "1+2*3")" = "7"') && !sh(d, 'node bin/calc.js "1+" 2>/dev/null') && sh(d, 'node --test');
      fs.rmSync(path.join(d, '.hidden'), { recursive: true, force: true });
      return ok;
    },
  },
  B2: {
    title: '接手带 bug 的库存项目 + 加功能',
    prompt: '这是一个库存管理小项目。用户反馈: 总价算错、低库存提醒漏报、按名字搜索区分了大小写、删除商品后数量统计不对。把这些 bug 都找出来修好, 然后加一个功能: src/export.js 导出 toCSV(inventory) 返回 CSV 字符串 (表头 sku,name,qty,price, 名字里有逗号或引号要按 CSV 规则加引号转义)。补测试, 跑 npm test 全部通过。',
    files: {
      'package.json': PKG,
      'src/inventory.js': [
        'export class Inventory {',
        '  constructor() { this.items = new Map(); this.count = 0; }',
        '  add(sku, name, qty, price) {',
        '    if (this.items.has(sku)) { this.items.get(sku).qty += qty; return; }',
        '    this.items.set(sku, { sku, name, qty, price });',
        '    this.count++;',
        '  }',
        '  remove(sku) { this.items.delete(sku); }',
        '  list() { return [...this.items.values()]; }',
        '}',
      ].join('\n') + '\n',
      'src/report.js': [
        "export const totalValue = (inv) => inv.list().reduce((s, i) => s + i.price, 0);",
        "export const lowStock = (inv, threshold = 5) => inv.list().filter((i) => i.qty < threshold - 1);",
        "export const search = (inv, q) => inv.list().filter((i) => i.name.includes(q));",
        "export const itemCount = (inv) => inv.count;",
      ].join('\n') + '\n',
      'test/basic.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { Inventory } from '../src/inventory.js';\ntest('add', () => { const i = new Inventory(); i.add('a', 'Apple', 2, 1.5); assert.equal(i.list().length, 1); });\n",
    },
    check: (d) => {
      write(d, { '.hidden/inv.check.mjs': [
        "import assert from 'node:assert/strict';",
        "import { Inventory } from '../src/inventory.js';",
        "import { totalValue, lowStock, search, itemCount } from '../src/report.js';",
        "import { toCSV } from '../src/export.js';",
        "const i = new Inventory();",
        "i.add('a', 'Apple', 2, 1.5); i.add('b', 'Banana, ripe', 10, 0.25); i.add('c', 'Cherry \"red\"', 4, 3);",
        "assert.equal(totalValue(i), 2 * 1.5 + 10 * 0.25 + 4 * 3);",
        "assert.deepEqual(lowStock(i).map((x) => x.sku).sort(), ['a', 'c']);",
        "assert.deepEqual(search(i, 'apple').map((x) => x.sku), ['a']);",
        "i.remove('b'); assert.equal(itemCount(i), 2);",
        "i.remove('zzz'); assert.equal(itemCount(i), 2);",
        "const csv = toCSV(i).trim().split(/\\r?\\n/);",
        "assert.equal(csv[0], 'sku,name,qty,price');",
        "assert.equal(csv[2], 'c,\"Cherry \"\"red\"\"\",4,3');",
        "i.add('b', 'Banana, ripe', 1, 0.25); assert.ok(toCSV(i).includes('\"Banana, ripe\"'));",
      ].join('\n') });
      const ok = sh(d, 'node .hidden/inv.check.mjs') && sh(d, 'node --test');
      fs.rmSync(path.join(d, '.hidden'), { recursive: true, force: true });
      return ok;
    },
  },
  B3: {
    title: '拆分大文件, 行为不变',
    prompt: '把 src/app.js 拆成模块: 文本处理函数放 src/text.js, 日期函数放 src/date.js, 数组工具放 src/array.js, src/app.js 只保留重新导出 (export * from 三个新文件), 所有函数的行为和导出名都不能变。拆完跑 npm test 确认现有测试全部通过, 再给每个新模块补至少一个测试。',
    files: (() => {
      const fns = {
        text: [
          "export const slug = (s) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');",
          "export const titleCase = (s) => s.replace(/\\b\\w/g, (c) => c.toUpperCase());",
          "export const truncate = (s, n) => (s.length <= n ? s : s.slice(0, n - 1) + '…');",
          "export const countWords = (s) => (s.trim() ? s.trim().split(/\\s+/).length : 0);",
          "export const reverseWords = (s) => s.split(' ').reverse().join(' ');",
        ],
        date: [
          "export const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;",
          "export const daysInMonth = (y, m) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];",
          "export const pad2 = (n) => String(n).padStart(2, '0');",
          "export const ymd = (d) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;",
          "export const addDays = (d, n) => new Date(d.getTime() + n * 86400000);",
        ],
        array: [
          "export const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));",
          "export const uniq = (a) => [...new Set(a)];",
          "export const groupBy = (a, f) => a.reduce((m, x) => ((m[f(x)] ||= []).push(x), m), {});",
          "export const sum = (a) => a.reduce((s, x) => s + x, 0);",
          "export const zip = (a, b) => a.slice(0, Math.min(a.length, b.length)).map((x, i) => [x, b[i]]);",
        ],
      };
      const app = ['// utilities, grown over time', ...fns.text, '', ...fns.date, '', ...fns.array].join('\n') + '\n';
      const t = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport * as A from '../src/app.js';\n" + [
        "test('text', () => { assert.equal(A.slug(' Hello World! '), 'hello-world'); assert.equal(A.titleCase('a b'), 'A B'); assert.equal(A.truncate('abcdef', 4), 'abc…'); assert.equal(A.countWords(' a  b '), 2); });",
        "test('date', () => { assert.equal(A.isLeap(2000), true); assert.equal(A.daysInMonth(2023, 2), 28); assert.equal(A.ymd(A.addDays(new Date(Date.UTC(2024, 1, 28)), 1)), '2024-02-29'); });",
        "test('array', () => { assert.deepEqual(A.chunk([1, 2, 3], 2), [[1, 2], [3]]); assert.deepEqual(A.uniq([1, 1, 2]), [1, 2]); assert.equal(A.sum([1, 2]), 3); assert.deepEqual(A.zip([1, 2, 3], ['a']), [[1, 'a']]); });",
      ].join('\n') + '\n';
      return { 'package.json': PKG, 'src/app.js': app, 'test/app.test.js': t, '.fns.json': JSON.stringify(fns) };
    })(),
    check: (d) => {
      const fns = JSON.parse(TASKS.B3.files['.fns.json']);
      write(d, { '.hidden/split.check.mjs': [
        "import assert from 'node:assert/strict';",
        "import * as T from '../src/text.js'; import * as D from '../src/date.js'; import * as R from '../src/array.js'; import * as A from '../src/app.js';",
        `const want = ${JSON.stringify(Object.fromEntries(Object.entries(fns).map(([k, v]) => [k, v.map((l) => l.match(/export const (\w+)/)[1])])))};`,
        "for (const n of want.text) assert.equal(typeof T[n], 'function', n);",
        "for (const n of want.date) assert.equal(typeof D[n], 'function', n);",
        "for (const n of want.array) assert.equal(typeof R[n], 'function', n);",
        "for (const n of [...want.text, ...want.date, ...want.array]) assert.equal(A[n], ({ ...T, ...D, ...R })[n], n);",
        "assert.equal(A.reverseWords('a b c'), 'c b a'); assert.deepEqual(A.groupBy([1, 2, 3], (x) => x % 2), { 1: [1, 3], 0: [2] });",
      ].join('\n') });
      const ok = sh(d, 'node .hidden/split.check.mjs') && sh(d, 'node --test') && !/=>/.test(read(d, 'src/app.js'))
        && sh(d, 'test $(ls test/*.test.js | wc -l) -ge 2');
      fs.rmSync(path.join(d, '.hidden'), { recursive: true, force: true });
      return ok;
    },
  },
  B4: {
    title: '25 个模块各埋一个 bug, 不改测试全修通',
    prompt: '这个项目的测试大面积失败。不要修改任何测试文件, 把 src/ 里的实现修对, 直到 npm test 全部通过。',
    files: (() => {
      const M = [
        ['clamp', '(x, lo, hi) => Math.min(lo, Math.max(x, hi))', "eq(f(5, 0, 10), 5); eq(f(-1, 0, 10), 0); eq(f(11, 0, 10), 10);"],
        ['range', '(a, b) => Array.from({ length: b - a - 1 }, (_, i) => a + i)', "deq(f(2, 5), [2, 3, 4]); deq(f(3, 3), []);"],
        ['mean', '(a) => a.reduce((s, x) => s + x, 0) / (a.length - 1)', "eq(f([2, 4, 6]), 4); eq(f([]), 0);"],
        ['median', '(a) => [...a].sort()[Math.floor(a.length / 2)]', "eq(f([10, 2, 3]), 3); eq(f([1, 2, 3, 4]), 2.5);"],
        ['capitalize', "(s) => s.charAt(1).toUpperCase() + s.slice(1)", "eq(f('hello'), 'Hello'); eq(f(''), '');"],
        ['isPalindrome', "(s) => s === s.split('').reverse().join('')", "eq(f('A man, a plan, a canal: Panama'), true); eq(f('abc'), false);"],
        ['fizz', "(n) => (n % 3 === 0 ? 'Fizz' : n % 5 === 0 ? 'Buzz' : n % 15 === 0 ? 'FizzBuzz' : String(n))", "eq(f(15), 'FizzBuzz'); eq(f(9), 'Fizz'); eq(f(10), 'Buzz'); eq(f(7), '7');"],
        ['countVowels', "(s) => (s.match(/[aeiou]/g) || []).length", "eq(f('AEIou'), 5); eq(f('xyz'), 0);"],
        ['flatten', '(a) => a.flat()', "deq(f([1, [2, [3, [4]]]]), [1, 2, 3, 4]);"],
        ['chunkString', "(s, n) => s.match(new RegExp('.{' + n + '}', 'g')) || []", "deq(f('abcde', 2), ['ab', 'cd', 'e']); deq(f('', 3), []);"],
        ['parseQuery', "(q) => Object.fromEntries(q.split('&').map((p) => p.split('=')))", "deq(f('?a=1&b=hello%20world'), { a: '1', b: 'hello world' }); deq(f(''), {});"],
        ['toRoman', "(n) => { const m = [[1000, 'M'], [500, 'D'], [100, 'C'], [50, 'L'], [10, 'X'], [5, 'V'], [1, 'I']]; let r = ''; for (const [v, s] of m) while (n >= v) { r += s; n -= v; } return r; }", "eq(f(1994), 'MCMXCIV'); eq(f(4), 'IV'); eq(f(2024), 'MMXXIV');"],
        ['daysBetween', '(a, b) => (new Date(b) - new Date(a)) / 86400000', "eq(f('2024-03-10', '2024-03-01'), 9); eq(f('2024-02-28', '2024-03-01'), 2);"],
        ['formatBytes', '(b) => `${(b / 1000).toFixed(1)} KB`', "eq(f(512), '512 B'); eq(f(1536), '1.5 KB'); eq(f(1048576), '1.0 MB');"],
        ['camelToSnake', "(s) => s.replace(/[A-Z]/g, (c) => '_' + c)", "eq(f('fooBarBaz'), 'foo_bar_baz'); eq(f('x'), 'x');"],
        ['uniqBy', '(a, key) => [...new Map(a.map((x) => [x[key], x])).values()]', "deq(f([{ id: 1, v: 'a' }, { id: 2, v: 'b' }, { id: 1, v: 'c' }], 'id'), [{ id: 1, v: 'a' }, { id: 2, v: 'b' }]);"],
        ['deepEqual', '(a, b) => JSON.stringify(a) === JSON.stringify(b)', "eq(f({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 }), true); eq(f({ a: 1 }, { a: 2 }), false); eq(f([1, 2], [2, 1]), false);"],
        ['sumDigits', "(n) => String(n).split('').reduce((s, d) => s + d, 0)", "eq(f(123), 6); eq(f(-123), 6); eq(f(0), 0);"],
        ['isPrime', '(n) => { for (let i = 2; i < n; i++) if (n % i === 0) return false; return true; }', "eq(f(1), false); eq(f(0), false); eq(f(2), true); eq(f(9), false); eq(f(97), true);"],
        ['gcd', '(a, b) => (a % b === 0 ? a : gcd(b, a % b))', "eq(f(12, 18), 6); eq(f(7, 13), 1); eq(f(-12, 18), 6);"],
        ['wordFreq', "(s) => s.split(' ').reduce((m, w) => ((m[w] = (m[w] || 0) + 1), m), {})", "deq(f('The the, THE!'), { the: 3 }); deq(f('a b a'), { a: 2, b: 1 });"],
        ['truncateWords', "(s, n) => s.split(' ').slice(0, n).join(' ') + '...'", "eq(f('a b c d', 2), 'a b...'); eq(f('a b', 5), 'a b');"],
        ['rotate', '(a, k) => a.slice(k).concat(a.slice(0, k))', "deq(f([1, 2, 3], 1), [2, 3, 1]); deq(f([1, 2, 3], 4), [2, 3, 1]); deq(f([1, 2, 3], -1), [3, 1, 2]); deq(f([], 2), []);"],
        ['pick', '(o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]))', "deq(f({ a: 1, b: 2 }, ['a', 'z']), { a: 1 });"],
        ['compareVersions', '(a, b) => a.localeCompare(b)', "eq(f('1.10.0', '1.9.0'), 1); eq(f('1.0', '1.0.0'), 0); eq(f('0.9', '1.0'), -1);"],
      ];
      const files = { 'package.json': PKG };
      M.forEach(([name, body, tests], i) => {
        const id = String(i + 1).padStart(2, '0');
        files[`src/m${id}_${name}.js`] = `export const ${name} = ${body};\n`.replace('gcd(b,', `${name}(b,`);
        files[`test/m${id}_${name}.test.js`] = `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { ${name} as f } from '../src/m${id}_${name}.js';\nconst eq = (a, b) => assert.deepStrictEqual(a, b); const deq = eq;\ntest('${name}', () => { ${tests} });\n`;
      });
      return files;
    })(),
    check: (d, orig) => sh(d, 'node --test') && Object.entries(orig).filter(([f]) => f.startsWith('test/')).every(([f, c]) => read(d, f) === c),
  },
};

/* --fixture <任务> <目录>: 只把任务的初始项目写出来 (检查题目本身), 不跑模型 */
if (args.includes('--fixture')) {
  const [task, dir] = args.slice(args.indexOf('--fixture') + 1);
  write(dir, Object.fromEntries(Object.entries(TASKS[task].files).filter(([f]) => !/^\.fns/.test(f))));
  console.log(`wrote ${task} → ${dir}`);
  process.exit(0);
}

function runOne(job) {
  return new Promise((resolve) => {
    const dir = path.join(root, `${job.task}-${job.tree}-${job.m.provider}-${job.rep}`);
    const home = path.join(dir, '.home');
    const ws = path.join(dir, 'ws');
    makeHome(home);
    /* 以 . 开头且不是 .gitignore 的条目是判分用的元数据, 不放进工作区 */
    write(ws, Object.fromEntries(Object.entries(TASKS[job.task].files).filter(([f]) => !/^\.fns/.test(f))));
    execFileSync('sh', ['-c', 'git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm init'], { cwd: ws });
    const treeRoot = job.tree === 'base' ? baseline : current;
    const t0 = Date.now();
    const child = spawn(path.join(treeRoot, 'node_modules/.bin/tsx'), [path.join(treeRoot, 'apps/cli/src/main.ts'),
      '-p', TASKS[job.task].prompt, '--provider', job.m.provider, '-m', job.m.model, '--yolo', '--output-format', 'json', '--timeout', '1500'], {
      cwd: ws, env: { ...process.env, HOME: home, NEOX_HOME_DIRNAME: '.neox', NEOX_DB_ENCRYPT: '0', NEOX_USE_DAEMON: '0',
        NEOX_DISABLE_AUTO_UPDATE_CHECK: '1', NO_COLOR: '1', K1: '', K2: '' },
    });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    const kill = setTimeout(() => child.kill('SIGKILL'), 1_560_000);
    child.on('close', (code) => {
      clearTimeout(kill);
      const json = (() => { const m = out.match(/\{"result"[\s\S]*?"error":[^}]*\}/); try { return m ? JSON.parse(m[0]) : null; } catch { return null; } })();
      const ok = TASKS[job.task].check(ws, TASKS[job.task].files);
      const changed = execFileSync('sh', ['-c', 'git status --porcelain | wc -l'], { cwd: ws }).toString().trim();
      resolve({ ...job, ok, code, secs: Math.round((Date.now() - t0) / 1000), changed: Number(changed), error: json?.error ?? (json ? null : out.slice(-300)) });
    });
  });
}

const jobs = [];
for (const task of Object.keys(TASKS)) {
  if (ONLY.length && !ONLY.includes(task)) continue;
  for (const m of MODELS) for (let rep = 1; rep <= REPEAT; rep++) for (const tree of ['base', 'cur']) jobs.push({ task, m, rep, tree });
}
const results = [];
let next = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (next < jobs.length) {
    const job = jobs[next++];
    const r = await runOne(job);
    results.push(r);
    process.stderr.write(`${r.ok ? '✓' : '✗'} ${r.task} ${r.tree} ${r.m.model} #${r.rep} ${r.secs}s${r.error ? ' err=' + String(r.error).slice(0, 120).replace(/\n/g, ' ') : ''}\n`);
  }
}));

console.log('\n| 任务 | 模型 | 基线 通过 / 平均秒 | 当前 通过 / 平均秒 |\n| --- | --- | --- | --- |');
for (const task of Object.keys(TASKS)) for (const m of MODELS) {
  const pick = (tree) => results.filter(r => r.task === task && r.m.model === m.model && r.tree === tree);
  const cell = (rs) => rs.length ? `${rs.filter(r => r.ok).length}/${rs.length} · ${Math.round(rs.reduce((a, r) => a + r.secs, 0) / rs.length)}s` : '—';
  if (pick('base').length || pick('cur').length) console.log(`| ${task} ${TASKS[task].title} | ${m.model} | ${cell(pick('base'))} | ${cell(pick('cur'))} |`);
}
const total = (tree) => results.filter(r => r.tree === tree);
console.log(`\n合计: 基线 ${total('base').filter(r => r.ok).length}/${total('base').length} · 当前 ${total('cur').filter(r => r.ok).length}/${total('cur').length}`);
fs.writeFileSync(path.join(os.tmpdir(), 'kab-real-results.json'), JSON.stringify(results, null, 2));
if (!args.includes('--keep')) fs.rmSync(root, { recursive: true, force: true });
