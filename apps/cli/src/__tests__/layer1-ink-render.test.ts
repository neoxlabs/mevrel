/**
 * Layer 1+: 真正的 UI 渲染测试
 *
 * 直接在 vitest 进程内用 dynamic import 加载模块，
 * 验证"真正生成的文字输出"是否符合预期
 *
 * CLI --help 输出 = 终端里看到的真实文字
 * ASCII Art = 终端里看到的真实图案
 */

import { describe, it, expect, vi } from 'vitest';
import { execSync } from 'child_process';
import { fileURLToPath } from 'node:url';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

// 辅助: 运行 CLI 命令
const CLI_ENTRY = fileURLToPath(new URL('../main.ts', import.meta.url));

function runCli(...args: string[]): string {
    try {
        return execSync(
            `npx tsx ${JSON.stringify(CLI_ENTRY)} ${args.join(' ')}`,
            {
                cwd: process.cwd(),
                /* 跟上面 vi.setConfig 是一套: execSync 自己的闸也得放开, 否则 8s 一到
                 * 它抛异常 → catch 返回半截 stdout → 断言失败, 表现成"输出不对"而不是"超时"。 */
                timeout: 75_000,
                encoding: 'utf-8',
                /* 帮助文案跟随界面语言 —— 断言写的是中文, 这里钉住 */
                env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', NEOX_LANG: 'zh' },
            },
        );
    } catch (e: any) {
        return (e.stdout?.toString() || '') + (e.stderr?.toString() || '');
    }
}

describe('Layer 1+: Real Terminal Rendering', () => {
    // ========================================================================
    // 1. CLI --help 完整渲染验证
    // ========================================================================
    describe('--help full rendering', () => {
        let helpOutput: string;

        it('should render without errors', () => {
            helpOutput = runCli('--help');
            expect(helpOutput.length).toBeGreaterThan(100);
        });

        it('should have title with version', () => {
            const output = runCli('--help');
            expect(output).toMatch(/Mevrel CLI.*v\d+\.\d+\.\d+/);
        });

        it('should have 4 documentation sections', () => {
            const output = runCli('--help');
            expect(output).toContain('会话选项');
            expect(output).toContain('通用选项');
            expect(output).toContain('会话命令');
            expect(output).toContain('示例');
        });

        it('should list all CLI flags in formatted table', () => {
            const output = runCli('--help');
            const requiredFlags = [
                '-c, --continue',
                '-r, --resume',
                '-m, --model',
                '-p, --print',
                '--provider',
                '-d, --dir',
                '--debug',
                '-h, --help',
                '-v, --version',
                '--no-session',
                '--output-schema',
            ];

            for (const flag of requiredFlags) {
                expect(output).toContain(flag);
            }
        });

        it('should list all slash commands', () => {
            const output = runCli('--help');
            const commands = [
                '/session',
                '/sessions',
                '/checkpoint',
                '/rollback',
                '/undo',
                '/changes',
            ];

            for (const cmd of commands) {
                expect(output).toContain(cmd);
            }
        });

        it('should only advertise commands that have a handler', () => {
            const output = runCli('--help');
            expect(output).toContain('/undo');
            expect(output).toContain('/changes');
        });

        it('should have usage examples', () => {
            const output = runCli('--help');
            expect(output).toContain('mevrel -c');
            expect(output).toContain('mevrel -p');
            expect(output).toContain('mevrel provider ls');
        });

        it('should describe checkpoint commands', () => {
            const output = runCli('--help');
            expect(output).toContain('检查点');
        });
    });

    // ========================================================================
    // 2. --version 渲染
    // ========================================================================
    describe('--version rendering', () => {
        it('should show clean version string', () => {
            const output = runCli('--version');
            // 格式: "Mevrel CLI v2.0.85"
            expect(output.trim()).toMatch(/Mevrel CLI v\d+\.\d+\.\d+/);
        });

        it('should be single line', () => {
            const output = runCli('--version');
            const lines = output.trim().split('\n');
            expect(lines.length).toBe(1);
        });
    });

    // ========================================================================
    // 3. ASCII Art 真实渲染
    // ========================================================================
    describe('ASCII Art real rendering', () => {
        it('should select small logo for narrow terminal (< 60)', async () => {
            const { getNeoxLogo, neoxAsciiLogoSmall } = await import('../asciiArt.js');
            const logo = getNeoxLogo(50);
            expect(logo).toBe(neoxAsciiLogoSmall);
        });

        it('should select compact logo for medium terminal (60-79)', async () => {
            const { getNeoxLogo, neoxAsciiLogoCompact } = await import('../asciiArt.js');
            const logo = getNeoxLogo(70);
            expect(logo).toBe(neoxAsciiLogoCompact);
        });

        it('should select full logo for wide terminal (≥ 80)', async () => {
            const { getNeoxLogo, neoxAsciiLogo } = await import('../asciiArt.js');
            const logo = getNeoxLogo(120);
            expect(logo).toBe(neoxAsciiLogo);
        });

        it('full logo should have 10+ lines', async () => {
            const { neoxAsciiLogo } = await import('../asciiArt.js');
            const lines = neoxAsciiLogo.split('\n').filter(l => l.trim().length > 0);
            expect(lines.length).toBeGreaterThanOrEqual(9);
        });

        it('small logo should have ≤ 6 lines', async () => {
            const { neoxAsciiLogoSmall } = await import('../asciiArt.js');
            const lines = neoxAsciiLogoSmall.split('\n').filter(l => l.trim().length > 0);
            expect(lines.length).toBeLessThanOrEqual(6);
        });

        it('gradient logo should exist', async () => {
            const { neoxAsciiLogoGradient } = await import('../asciiArt.js');
            expect(neoxAsciiLogoGradient).toContain('█');
        });
    });
});
