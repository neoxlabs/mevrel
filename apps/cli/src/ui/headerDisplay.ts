import chalk from 'chalk';
import { getNeoxLogo } from '../asciiArt.js';
import { colors } from '../constants.js';
import { NeoxTheme, paint, tint } from '../ink/theme.js';
import { t, isZh } from '../i18n/index.js';

interface RenderMainHeaderOptions {
  workDir: string;
  providerDisplayName: string;
  model: string;
  toolsCount: number;
}

export function renderMainHeader(options: RenderMainHeaderOptions): void {
  console.clear();
  console.log();

  const logo = getNeoxLogo(process.stdout.columns);
  const logoLines = logo.split('\n');

  logoLines.forEach((line, index) => {
    if (!line.trim()) {
      console.log();
      return;
    }
    /* 标志渐变取主题表 (浅陶三叶 / 黑玻璃银色), 不再是写死的青-紫-粉 */
    const grad = NeoxTheme.logoGradient;
    const progress = index / Math.max(logoLines.length - 1, 1);
    const coloredLine = paint(grad[Math.min(grad.length - 1, Math.floor(progress * grad.length))])(line);
    console.log(coloredLine);
  });

  console.log();
  console.log(colors.dim(`  ${'─'.repeat(50)}`));
  console.log();

  const workDirShort = options.workDir.replace(process.env.HOME || '', '~');
  console.log(colors.dim('  Provider: ') + colors.info(options.providerDisplayName));
  console.log(colors.dim('  Model:    ') + colors.info(options.model));
  console.log(colors.dim('  Dir:      ') + colors.info(workDirShort));
  console.log(colors.dim('  Tools:    ') + colors.info(options.toolsCount.toString()));
  console.log();
  console.log(
    colors.dim('  Type ') + colors.highlight('/help') + colors.dim(' for commands  │  ') +
    colors.highlight('ESC') + colors.dim(' to interrupt  │  ') +
    colors.error('Ctrl+C') + colors.dim(' to exit'),
  );
  console.log();
  console.log(colors.dim('─'.repeat(50)));
}

export function showProviderConfigurationGuidePanel(): void {
  const g = t().providerGuide;
  const zh = isZh();
  console.clear();
  console.log();
  console.log(tint.faint('━'.repeat(60)));
  console.log();
  console.log(`  ${tint.warn('⚠')}  ${chalk.bold(g.welcome)}`);
  console.log();
  console.log(`  ${g.noProviderDetected}`);
  console.log(tint.dim(`  ${g.needConfig}`));
  console.log();
  console.log(chalk.bold(`  ${g.quickStart}`));
  console.log(tint.dim(`    • ${g.quickStartUseServices}`));
  console.log(tint.dim(`    • ${g.quickStartApiKey}`));
  console.log(tint.dim(`    • ${g.quickStartProxy}`));
  console.log();
  console.log(chalk.bold(`  ${g.supportedProviders}`));
  console.log('    OpenAI' + tint.dim(zh ? ' - GPT-4o, GPT-4, o3-mini 等' : ' - GPT-4o, GPT-4, o3-mini, etc.'));
  console.log('    Anthropic' + tint.dim(zh ? ' - Claude Sonnet 4.5, Claude Opus 等' : ' - Claude Sonnet 4.5, Claude Opus, etc.'));
  console.log('    Gemini' + tint.dim(zh ? ' - Gemini 2.5 系列' : ' - Gemini 2.5 series'));
  console.log((zh ? '    豆包 (Doubao)' : '    Doubao') + tint.dim(zh ? ' - 火山方舟深度思考模型' : ' - Volcengine Ark deep-reasoning models'));
  console.log();
  console.log(tint.faint('━'.repeat(60)));
  console.log();
}
