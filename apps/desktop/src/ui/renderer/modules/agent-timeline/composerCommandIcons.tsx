/**
 * composerCommandIcons — Mevrel 输入框指令 / 技能 / 首页起手专用手绘光学矢量图标集
 *
 * 严格遵守 AGENTS.md UI Icon 规范：
 *   1. 无任何背景底框、无圆底徽章，直接干净悬浮在宿主表面；
 *   2. 统一 24×24 光学网格、strokeLinecap="round" / strokeLinejoin="round"；
 *   3. 主墨色（currentColor）极简线稿为主，仅在核心语义元素点缀克制语义色（通过 --nx-ico-accent 控色）。
 */
import React from 'react';

export interface ActiveSlashCommand {
  /** 逻辑 ID: 'target' | 'research' | 'target-refine' | skillId */
  id: string;
  /** 视觉类别: 驱动图标局部点缀色与输入框细微呼吸描边 */
  tone: 'target' | 'research' | 'skill';
  /** 展示名: 短促直白，如「目标」「深度调研」或技能名 */
  label: string;
  /** 提交时拼在正文前的真实指令前缀，如 '/target ' | '/research ' | '@skill:foo\n' */
  prefix: string;
  /** 挂上此命令后的专属占位提示 */
  placeholder: string;
  /** 原始图标键（内置 id 或 skill id） */
  iconKey: string;
}

const SVG_BASE = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
};

/** 首页起手卡片（Work & Code）定制极简图标 — 无底框，主墨色外廓 + 克制单点语义色 */
export const StarterGlyph: React.FC<{ id: string; size?: number }> = ({ id, size = 16 }) => {
  const p = { ...SVG_BASE, width: size, height: size };
  switch (id) {
    /* 做一份 PPT: 演示画幅 + 右下暖珊瑚色柱形条 */
    case 'ppt':
    case 'report-deck':
      return (
        <svg {...p}>
          <rect x="3" y="4.5" width="18" height="12.5" rx="2.5" />
          <path d="M12 17v3.5M8.5 20.5h7" />
          <path d="M7.5 13V10.5M11.5 13V8.2M15.5 13V9.5" stroke="var(--nx-starter-accent, #e07855)" strokeWidth="1.9" />
        </svg>
      );
    /* 整理成表格 / 分析表格数据: 圆角表格 + 翡翠绿表头线 */
    case 'sheet':
    case 'analysis':
      return (
        <svg {...p}>
          <rect x="3.5" y="4" width="17" height="16" rx="2.6" />
          <path d="M3.5 9.2h17" stroke="var(--nx-starter-accent, #3fb984)" strokeWidth="1.85" />
          <path d="M9.5 9.2V20M15 9.2V20M3.5 14.6h17" opacity="0.82" />
        </svg>
      );
    /* 写一篇报告 / 周报 / 纪要 / 合同: 折角文档 + 钴蓝标题首行 */
    case 'report':
    case 'weekly':
    case 'minutes':
    case 'contract':
      return (
        <svg {...p}>
          <path d="M6.5 3.5h7.6L19 8.4V18.5a2 2 0 0 1-2 2H6.5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z" />
          <path d="M14 3.5V8.5H19" />
          <path d="M8.2 12.2h7.6" stroke="var(--nx-starter-accent, #5b8cff)" strokeWidth="1.9" />
          <path d="M8.2 15.8h5.2" opacity="0.82" />
        </svg>
      );
    /* 做个短视频: 电影胶片圆角取景框 + 暖紫/琥珀播放三角 */
    case 'video':
      return (
        <svg {...p}>
          <rect x="3" y="5" width="18" height="14" rx="3" />
          <path
            d="M10.2 9.2 15.4 12l-5.2 2.8V9.2Z"
            stroke="var(--nx-starter-accent, #a78bfa)"
            fill="var(--nx-starter-accent, #a78bfa)"
            fillOpacity="0.22"
            strokeWidth="1.7"
          />
        </svg>
      );
    case 'explain':
      return (
        <svg {...p}>
          <circle cx="11" cy="11" r="6.5" />
          <path d="m16 16 4.2 4.2" />
          <path d="M9.3 9.4 7.8 11l1.5 1.6M12.7 9.4l1.5 1.6-1.5 1.6" stroke="var(--nx-starter-accent, #5b8cff)" />
        </svg>
      );
    case 'bug':
      return (
        <svg {...p}>
          <rect x="7.5" y="7.5" width="9" height="11" rx="4.5" />
          <path d="M9.5 7.5V6a2.5 2.5 0 0 1 5 0v1.5M4 11h3.5M16.5 11H20M4.8 15.8 7.6 14.5M19.2 15.8l-2.8-1.3" />
          <path d="M12 10.5v4.5" stroke="var(--nx-starter-accent, #ef6b6b)" strokeWidth="1.9" />
        </svg>
      );
    case 'feature':
      return (
        <svg {...p}>
          <path d="M12 3.5 14.2 9.8 20.5 12 14.2 14.2 12 20.5 9.8 14.2 3.5 12 9.8 9.8 12 3.5Z" />
          <circle cx="12" cy="12" r="1.4" fill="var(--nx-starter-accent, #f0b050)" stroke="none" />
        </svg>
      );
    case 'test':
      return (
        <svg {...p}>
          <path d="M9 3.5h6M10.2 3.5v5.3L5.6 17a2.2 2.2 0 0 0 1.9 3.3h9a2.2 2.2 0 0 0 1.9-3.3l-4.6-8.2V3.5" />
          <path d="m9.4 15.2 1.8 1.8 3.6-3.8" stroke="var(--nx-starter-accent, #3fb984)" strokeWidth="1.9" />
        </svg>
      );
    case 'review':
      return (
        <svg {...p}>
          <circle cx="7" cy="6" r="2.2" />
          <circle cx="17" cy="18" r="2.2" />
          <path d="M7 8.2V18M17 15.8V9.5a2.5 2.5 0 0 0-2.5-2.5H12" />
          <path d="m14 5-2 2 2 2" stroke="var(--nx-starter-accent, #a78bfa)" />
        </svg>
      );
    case 'newapp':
      return (
        <svg {...p}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.8" />
          <path d="M3.5 9h17" opacity="0.7" />
          <path d="m9.5 12.5-2 2 2 2M14.5 12.5l2 2-2 2" stroke="var(--nx-starter-accent, #5b8cff)" />
        </svg>
      );
    default:
      return (
        <svg {...p}>
          <path d="M12 4.5 13.9 10.1 19.5 12 13.9 13.9 12 19.5 10.1 13.9 4.5 12 10.1 10.1 12 4.5Z" />
        </svg>
      );
  }
};

/** `/` 指令菜单 & 输入框命令令牌共用手绘图标 — 菜单与输入框令牌使用完全同一枚矢量实现“图标形变/延续” */
export const SlashCommandIcon: React.FC<{
  id: string;
  builtin?: boolean;
  size?: number;
  accent?: boolean;
}> = ({ id, builtin, size = 15, accent = false }) => {
  const p = { ...SVG_BASE, width: size, height: size, strokeWidth: 1.7 };
  const key = id.toLowerCase();

  /* 1. 内置命令家族 */
  if (key === 'target' || key === 'goal') {
    /* 精密秒表/长跑计时器: 顶部按钮 + 表盘 + 琥珀色指针（与图 1 语义一致、Mevrel 精绘） */
    return (
      <svg {...p}>
        <path d="M9.5 3h5M12 3v2.5M18.3 7.7l1.3-1.3" />
        <circle cx="12" cy="13.5" r="7.2" />
        <path
          d="M12 13.5V9.6"
          stroke={accent ? '#f59e0b' : 'var(--nx-cmd-target, #e5a93c)'}
          strokeWidth="1.95"
        />
        <circle cx="12" cy="13.5" r="1.05" fill={accent ? '#f59e0b' : 'var(--nx-cmd-target, #e5a93c)'} stroke="none" />
      </svg>
    );
  }
  if (key === 'research') {
    /* 深度调研: 双轨轨道棱镜 / 广角探针 + 钴蓝核心点 */
    return (
      <svg {...p}>
        <circle cx="11.2" cy="11.2" r="6.4" />
        <path d="m16 16 4.2 4.2" />
        <path d="M8.3 11.2a2.9 2.9 0 0 1 2.9-2.9" stroke={accent ? '#60a5fa' : 'var(--nx-cmd-research, #5b8cff)'} strokeWidth="1.9" />
        <circle cx="11.2" cy="11.2" r="1.25" fill={accent ? '#60a5fa' : 'var(--nx-cmd-research, #5b8cff)'} stroke="none" />
      </svg>
    );
  }
  if (key === 'target-status') {
    return (
      <svg {...p}>
        <circle cx="12" cy="12" r="8" strokeDasharray="36 14" />
        <path d="M8.5 13.2 11 10.6l2.3 2.1 2.8-3.4" stroke="var(--nx-cmd-target, #e5a93c)" strokeWidth="1.85" />
      </svg>
    );
  }
  if (key === 'target-refine') {
    return (
      <svg {...p}>
        <path d="M4.5 19.5h4.2l9.8-9.8a2.1 2.1 0 0 0-3-3L5.7 16.5 4.5 19.5Z" />
        <path d="m13.6 8.6 3 3" stroke="var(--nx-cmd-target, #e5a93c)" />
      </svg>
    );
  }
  if (key === 'target-off') {
    return (
      <svg {...p}>
        <circle cx="12" cy="12" r="8" />
        <rect x="9.2" y="9.2" width="5.6" height="5.6" rx="1.2" stroke="var(--neox-err, #ef6b6b)" />
      </svg>
    );
  }
  if (key === 'compact') {
    /* 压缩上下文: 环形收拢双弧 */
    return (
      <svg {...p}>
        <path d="M5.2 12a6.8 6.8 0 0 1 11.6-4.8" />
        <path d="M18.8 12a6.8 6.8 0 0 1-11.6 4.8" />
        <path d="m14.8 7.2 2.4.1-.2-2.4M9.2 16.8l-2.4-.1.2 2.4" />
        <circle cx="12" cy="12" r="1.7" opacity="0.85" />
      </svg>
    );
  }
  if (key === 'clear') {
    /* 清空上下文: 轻盈扫除星辉 */
    return (
      <svg {...p}>
        <path d="M4.5 19.5 10.8 13.2" />
        <path d="M14.2 5.2 15.4 8.6 18.8 9.8 15.4 11 14.2 14.4 13 11 9.6 9.8 13 8.6 14.2 5.2Z" />
        <path d="M18.2 15.2 18.8 17 20.5 17.6 18.8 18.2 18.2 19.9 17.6 18.2 15.9 17.6 17.6 17 18.2 15.2Z" opacity="0.7" />
      </svg>
    );
  }

  /* 2. 技能按语义域匹配手绘极简图标（无背景底框） */
  if (/anim|motion|video|hyperframe|remotion|explainer/.test(key)) {
    return (
      <svg {...p}>
        <rect x="3.5" y="5" width="17" height="14" rx="2.8" />
        <path d="M10.2 9.4 15.2 12l-5 2.6V9.4Z" stroke={accent ? '#a78bfa' : 'currentColor'} />
      </svg>
    );
  }
  if (/computer-use|desktop|mac|browser|screen/.test(key)) {
    return (
      <svg {...p}>
        <rect x="3" y="4.5" width="18" height="12.5" rx="2.4" />
        <path d="M8.5 20h7M12 17v3" />
        <path d="m10 8.8 4.4 2.2-1.8.8-.8 1.8L10 8.8Z" stroke={accent ? '#5b8cff' : 'currentColor'} />
      </svg>
    );
  }
  if (/chart|data|excel|sheet|table|csv|aitable|stat/.test(key)) {
    return (
      <svg {...p}>
        <path d="M4.5 19.5h15" />
        <path d="M7.5 16v-4.5M12 16V7.5M16.5 16v-6.5" stroke={accent ? '#3fb984' : 'currentColor'} strokeWidth="1.9" />
      </svg>
    );
  }
  if (/delegate|agent|swarm|team|orch/.test(key)) {
    return (
      <svg {...p}>
        <circle cx="12" cy="6.2" r="2.3" />
        <circle cx="6.2" cy="17.2" r="2.3" />
        <circle cx="17.8" cy="17.2" r="2.3" />
        <path d="M10.7 8.2 7.5 15M13.3 8.2 16.5 15M8.5 17.2h7" opacity="0.82" />
      </svg>
    );
  }
  if (/ppt|slide|deck/.test(key)) {
    return (
      <svg {...p}>
        <rect x="3.5" y="4.5" width="17" height="12.5" rx="2.4" />
        <path d="M12 17v3M8.8 20h6.4M7.8 11.5h5.2M7.8 8.8h8.4" />
      </svg>
    );
  }
  if (/calendar|schedule|cron|todo|reminder|minutes/.test(key)) {
    return (
      <svg {...p}>
        <rect x="4" y="5.5" width="16" height="14.5" rx="2.4" />
        <path d="M8 3.5v3.5M16 3.5v3.5M4 10h16" />
        <path d="m9.5 14.8 1.7 1.7 3.5-3.6" stroke={accent ? '#3fb984' : 'currentColor'} />
      </svg>
    );
  }
  if (/mail|chat|dingtalk|msg|contact|card/.test(key)) {
    return (
      <svg {...p}>
        <path d="M5 6.5h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7.5L7 20.5v-3H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z" />
        <path d="M8 11h8M8 14h4.8" opacity="0.8" />
      </svg>
    );
  }
  if (/search|aisearch|web|fetch|wiki|doc|drive|pdf|md/.test(key)) {
    return (
      <svg {...p}>
        <path d="M6.5 4h7.5L18.5 8.5V18a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
        <path d="M14 4v4.5h4.5M8.5 12.5h7M8.5 15.8h4.5" />
      </svg>
    );
  }
  if (/image|design|theme|ui|photo|draw/.test(key)) {
    return (
      <svg {...p}>
        <rect x="3.5" y="4.5" width="17" height="15" rx="2.8" />
        <circle cx="9" cy="9.5" r="1.4" />
        <path d="m20 15.5-4.6-4.4L7 19.5" />
      </svg>
    );
  }

  /* 默认技能图标: 极简双星菱形（无底框） */
  return (
    <svg {...p}>
      <path d="M12 4 14 10 20 12 14 14 12 20 10 14 4 12 10 10 12 4Z" stroke={builtin ? 'currentColor' : (accent ? '#818cf8' : 'currentColor')} />
    </svg>
  );
};

export const HashKindIcon: React.FC<{ kind: 'selection' | 'activeFile' | 'tab'; size?: number }> = ({ kind, size = 14 }) => {
  const p = { ...SVG_BASE, width: size, height: size, strokeWidth: 1.7 };
  if (kind === 'selection') {
    return (
      <svg {...p}>
        <path d="M5 7h4M15 7h4M5 17h4M15 17h4M7 5v14M17 5v14" opacity="0.85" />
        <path d="M10 12h4" stroke="var(--neox-primary-500, #5b8cff)" strokeWidth="2" />
      </svg>
    );
  }
  if (kind === 'activeFile') {
    return (
      <svg {...p}>
        <path d="M6.5 3.5h7.5L18.5 8v10.5a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z" />
        <path d="M14 3.5V8h4.5" />
      </svg>
    );
  }
  return (
    <svg {...p}>
      <rect x="4" y="6" width="13" height="13" rx="2.2" />
      <path d="M8 6V4.8A1.8 1.8 0 0 1 9.8 3h8.4A1.8 1.8 0 0 1 20 4.8v8.4a1.8 1.8 0 0 1-1.8 1.8H17" opacity="0.75" />
    </svg>
  );
};

/** 根据内置指令或技能条目构造输入框内联令牌元数据 */
export function buildActiveSlashCommand(
  item: { id: string; name: string; builtin?: boolean; fillPrefix?: string },
  isZh: boolean,
): ActiveSlashCommand | null {
  if (item.builtin) {
    if (item.id === 'target') {
      return {
        id: 'target',
        tone: 'target',
        label: isZh ? '目标' : 'goal',
        prefix: '/target ',
        placeholder: isZh ? '描述你的长期目标，完成后自动汇报…' : 'Describe your long-running goal…',
        iconKey: 'target',
      };
    }
    if (item.id === 'research') {
      return {
        id: 'research',
        tone: 'research',
        label: isZh ? '深度调研' : 'research',
        prefix: '/research ',
        placeholder: isZh ? '输入要深度调研的课题，多个调研员并行查证…' : 'Enter a topic for parallel cited deep research…',
        iconKey: 'research',
      };
    }
    if (item.id === 'target-refine') {
      return {
        id: 'target-refine',
        tone: 'target',
        label: isZh ? '修改目标' : 'refine',
        prefix: '/target refine ',
        placeholder: isZh ? '输入调整后的目标描述，保留当前进度…' : 'Describe the updated goal while keeping progress…',
        iconKey: 'target-refine',
      };
    }
    return null;
  }
  /* 技能条目: 不再把难看的 `@skill:xxx` 原文堆进输入框，直接变成清爽图标令牌 */
  return {
    id: item.id,
    tone: 'skill',
    label: item.id,
    prefix: `@skill:${item.id}\n`,
    placeholder: isZh ? `配合 /${item.id} 描述你的任务…` : `Describe your task with /${item.id}…`,
    iconKey: item.id,
  };
}

/** 识别用户在输入框首部手动敲完空格的命令前缀（如 `/target ` / `/research ` / `/goal `）自动形变为令牌 */
export function matchTypedSlashToken(
  text: string,
  isZh: boolean,
): { cmd: ActiveSlashCommand; rest: string } | null {
  const m = /^\/(target|goal|research)\s(.*)$/s.exec(text);
  if (!m) return null;
  const raw = m[1].toLowerCase();
  const id = raw === 'goal' ? 'target' : raw;
  const cmd = buildActiveSlashCommand({ id, name: `/${id}`, builtin: true }, isZh);
  return cmd ? { cmd, rest: m[2] } : null;
}
