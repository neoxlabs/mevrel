/**
 * 模型 id → 好读的短名: deepseek-v4.1-flash-promo → DeepSeek V4.1 Flash 特惠。
 * 旁边已经有 logo 时 (团队面板) 传 keepBrand=false, 去掉 DeepSeek 前缀 —— logo 已经表明是哪家。
 * 时间线标题没有 logo, 留着品牌名。
 */
import { HUB_NAME } from '../agentHub/hubNames';

const BRAND: Record<string, string> = {
  deepseek: 'DeepSeek', glm: 'GLM', gpt: 'GPT', mimo: 'MiMo', qwen: 'Qwen', kimi: 'Kimi',
  claude: 'Claude', gemini: 'Gemini', grok: 'Grok', doubao: 'Doubao',
  minimax: 'MiniMax', mistral: 'Mistral', devstral: 'Devstral', hunyuan: '混元', muse: 'Muse',
};

export function prettyModel(id: string | undefined, isZh: boolean, keepBrand = false): string {
  if (!id) return '';
  /* 本机外部 Agent (团队成员 model = codex / claude_code / deepseek_harness …): 就叫它的名字 */
  if (HUB_NAME[id]) return HUB_NAME[id];
  const tail =(id.split('/').pop() || id).replace(/^[\w.-]+:/, '').replace(/-\d{8,}$/, '');
  const parts = tail.split('-').filter(Boolean);
  if (!keepBrand && parts[0]?.toLowerCase() === 'deepseek') parts.shift();
  const formatted = parts.map((p, i) => {
    const l = p.toLowerCase();
    if (l === 'promo') return isZh ? '特惠' : 'Promo';
    if (l === 'eco') return isZh ? '经济' : 'Eco';
    if (i === 0 && BRAND[l]) return BRAND[l];
    if (/^v?\d/.test(l)) return l.startsWith('v') ? `V${p.slice(1)}` : p;
    return p.charAt(0).toUpperCase() + p.slice(1);
  });
  /* 合并相邻短版本号段: ["Claude","Opus","4","8"] → "Claude Opus 4.8", 保留 4 位日期后缀 ("1214"/"1017") */
  const joined: string[] = [];
  for (const tok of formatted) {
    const prev = joined[joined.length - 1];
    if (prev && /^\d{1,2}$/.test(prev) && /^\d{1,2}$/.test(tok)) {
      joined[joined.length - 1] = `${prev}.${tok}`;
    } else {
      joined.push(tok);
    }
  }
  return joined.join(' ');
}
