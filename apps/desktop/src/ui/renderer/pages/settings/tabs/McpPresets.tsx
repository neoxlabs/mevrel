import React from 'react';
import { isDarkInvertPluginLogo, pluginLogoUrl } from '../../plugins/pluginBrandAssets';

export interface McpPreset {
  id: string;
  name: string;
  desc: string;
  /** 本地命令 */
  command?: string;
  args?: string[];
  /** 远程地址 (Streamable HTTP) */
  url?: string;
  /** 要填的环境变量: 名字 → 说明 (值留空让用户填) */
  keys?: Record<string, string>;
  /** 命令行参数里要用户填的占位 (飞书的 app id / secret 走参数) */
  argKeys?: string[];
  logo: React.ReactNode;
  region: 'cn' | 'global';
}

const home = () => (window as any).neox?.osInfo?.homedir || '~';

/* 极简无底框字标 / 手绘线稿 (符合 AGENTS.md UI Icon 规范: 严禁彩色方底框裹图标) */
const GlyphMark: React.FC<{ children: React.ReactNode; accent?: string }> = ({ children, accent }) => (
  <span className="mcp3-preset__glyph" style={accent ? { color: accent } : undefined}>{children}</span>
);
const MonoWord: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="mcp3-preset__mono">{children}</span>
);
const Img: React.FC<{ name: string; fallback: React.ReactNode }> = ({ name, fallback }) => {
  const url = pluginLogoUrl(name);
  const invert = isDarkInvertPluginLogo(name);
  return url
    ? <img className={`mcp3-preset__img${invert ? ' is-dark-invert' : ''}`} src={url} alt="" />
    : <>{fallback}</>;
};

export function mcpPresets(zh: boolean): McpPreset[] {
  return [
    {
      id: 'playwright', name: 'Playwright', region: 'global',
      desc: zh ? '让 Agent 开浏览器点网页、填表、截图' : 'Drive a real browser: click, fill, screenshot',
      command: 'npx', args: ['-y', '@playwright/mcp@latest'],
      logo: <Img name="playwright" fallback={<MonoWord>Pw</MonoWord>} />,
    },
    {
      id: 'filesystem', name: zh ? '本地文件' : 'Filesystem', region: 'global',
      desc: zh ? '读写你指定的文件夹 (默认「文稿」)' : 'Read & write a folder you choose',
      command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', `${home()}/Documents`],
      logo: (
        <GlyphMark>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3.25 7.25a2 2 0 0 1 2-2h4.2l1.8 2h7.5a2 2 0 0 1 2 2v8.25a2 2 0 0 1-2 2H5.25a2 2 0 0 1-2-2V7.25Z" />
            <path d="M3.25 10.25h17.5" stroke="#d9922b" />
          </svg>
        </GlyphMark>
      ),
    },
    {
      id: 'context7', name: 'Context7', region: 'global',
      desc: zh ? '查最新的框架 / 库文档, 写代码不再用过时 API' : 'Up-to-date docs for any library',
      url: 'https://mcp.context7.com/mcp',
      logo: (
        <GlyphMark>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 4.75h10.5A2.5 2.5 0 0 1 18 7.25v12.5a.5.5 0 0 1-.82.38L13.5 17.2l-3.68 2.93A.5.5 0 0 1 9 19.75V7.25A2.5 2.5 0 0 0 6.5 4.75H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4" />
            <path d="M12.25 9.25h3l-2.25 4.5" stroke="#3b82f6" />
          </svg>
        </GlyphMark>
      ),
    },
    {
      id: 'deepwiki', name: 'DeepWiki', region: 'global',
      desc: zh ? '问任意 GitHub 开源仓库「这个项目怎么用」' : 'Ask questions about any GitHub repo',
      url: 'https://mcp.deepwiki.com/mcp',
      logo: (
        <GlyphMark>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 6.25c-1.8-1.4-4.2-2-7.25-2v12.5c3.05 0 5.45.6 7.25 2 1.8-1.4 4.2-2 7.25-2V4.25c-3.05 0-5.45.6-7.25 2Z" />
            <path d="M12 6.25v12.5" stroke="#3b82f6" />
          </svg>
        </GlyphMark>
      ),
    },
    {
      id: 'sequential-thinking', name: zh ? '分步思考' : 'Sequential Thinking', region: 'global',
      desc: zh ? '复杂问题拆成一步步推理' : 'Break hard problems into steps',
      command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
      logo: (
        <GlyphMark>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="6.5" cy="6.5" r="2.25" />
            <circle cx="17.5" cy="12" r="2.25" stroke="#8b5cf6" />
            <circle cx="6.5" cy="17.5" r="2.25" />
            <path d="M8.6 7.55 15.4 10.95" />
            <path d="M15.4 13.05 8.6 16.45" />
          </svg>
        </GlyphMark>
      ),
    },
    {
      id: 'feishu', name: zh ? '飞书' : 'Feishu / Lark', region: 'cn',
      desc: zh ? '读写飞书文档、多维表格、发消息 (需要应用 ID / Secret)' : 'Docs, Base and messages (app ID / secret)',
      command: 'npx', args: ['-y', '@larksuiteoapi/lark-mcp', 'mcp', '-a', '<APP_ID>', '-s', '<APP_SECRET>'],
      argKeys: ['<APP_ID>', '<APP_SECRET>'],
      logo: (
        <GlyphMark>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4.5 5.25 19.75 10.5l-6.1 2.65-2.65 6.1L4.5 5.25Z" />
            <path d="M10.2 11.4 19.75 10.5" stroke="#3370ff" />
          </svg>
        </GlyphMark>
      ),
    },
    {
      id: 'amap', name: zh ? '高德地图' : 'Amap', region: 'cn',
      desc: zh ? '查地点、路线、天气 (需要高德 Key)' : 'Places, routes, weather (Amap key)',
      command: 'npx', args: ['-y', '@amap/amap-maps-mcp-server'],
      keys: { AMAP_MAPS_API_KEY: zh ? '高德开放平台的 Web 服务 Key' : 'Amap Web Service key' },
      logo: (
        <GlyphMark>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 20.5s6.5-5.35 6.5-10.75a6.5 6.5 0 1 0-13 0C5.5 15.15 12 20.5 12 20.5Z" />
            <circle cx="12" cy="9.75" r="2.25" stroke="#1a8cff" />
          </svg>
        </GlyphMark>
      ),
    },
    {
      id: 'notion', name: 'Notion', region: 'global',
      desc: zh ? '搜索、读写 Notion 页面和数据库 (需要 Integration Token)' : 'Search and edit Notion (integration token)',
      command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'],
      keys: { NOTION_TOKEN: 'ntn_…' },
      logo: <Img name="notion" fallback={<MonoWord>N</MonoWord>} />,
    },
    {
      id: 'github', name: 'GitHub', region: 'global',
      desc: zh ? '查 issue / PR、建 issue (需要 Personal Access Token)' : 'Issues and PRs (personal access token)',
      command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'],
      keys: { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_…' },
      logo: <Img name="github" fallback={<MonoWord>GH</MonoWord>} />,
    },
    {
      id: 'slack', name: 'Slack', region: 'global',
      desc: zh ? '读频道、发消息 (需要 Bot Token)' : 'Read channels, post messages (bot token)',
      command: 'npx', args: ['-y', '@modelcontextprotocol/server-slack'],
      keys: { SLACK_BOT_TOKEN: 'xoxb-…', SLACK_TEAM_ID: 'T…' },
      logo: <Img name="slack" fallback={<MonoWord>Sl</MonoWord>} />,
    },
  ];
}

export function presetNeedsKey(p: McpPreset): boolean {
  return !!(p.keys && Object.keys(p.keys).length) || !!(p.argKeys && p.argKeys.length);
}

export function presetToConfig(p: McpPreset) {
  return p.url
    ? { id: p.id, name: p.name, transport: 'http' as const, url: p.url, autoConnect: true, enabled: true }
    : { id: p.id, name: p.name, transport: 'stdio' as const, command: p.command, args: p.args, autoConnect: true, enabled: true };
}

export const McpPresetGallery: React.FC<{
  zh: boolean;
  installedIds: Set<string>;
  busyId: string | null;
  onPick: (p: McpPreset) => void;
}> = ({ zh, installedIds, busyId, onPick }) => (
  <div className="mcp3-presets">
    <div className="mcp3-presets__head">
      <b>{zh ? '常用服务' : 'Popular'}</b>
      <span>{zh ? '点一下就装好; 带「要 Key」的填完 Key 再保存' : 'One click to add; ones marked "key" need a key first'}</span>
    </div>
    <div className="mcp3-presets__grid">
      {mcpPresets(zh).map((p) => {
        const installed = installedIds.has(p.id);
        const needsKey = presetNeedsKey(p);
        return (
          <button
            key={p.id}
            type="button"
            className={`mcp3-preset${installed ? ' is-installed' : ''}`}
            disabled={installed || busyId === p.id}
            onClick={() => onPick(p)}
            title={p.desc}
          >
            <span className="mcp3-preset__logo">{p.logo}</span>
            <span className="mcp3-preset__body">
              <span className="mcp3-preset__name">
                {p.name}
                {p.region === 'cn' && <i className="mcp3-preset__tag">{zh ? '国内' : 'CN'}</i>}
              </span>
              <span className="mcp3-preset__desc">{p.desc}</span>
            </span>
            <span className={`mcp3-preset__act${needsKey ? ' is-key' : ''}`}>
              {installed ? (zh ? '已添加' : 'Added')
                : busyId === p.id ? (zh ? '安装中…' : 'Adding…')
                  : needsKey ? (zh ? '要 Key' : 'Key') : (zh ? '添加' : 'Add')}
            </span>
          </button>
        );
      })}
    </div>
  </div>
);
