import './SkillsTab.css';
import React from 'react';
import { useSettingsContext } from '../SettingsContext';
import { useI18n } from '../../../hooks/useI18n';
import Icons from '../../../components/Icons';
import { CustomSelect } from '../../../components/CustomSelect';
import { PageTitle, NeoxButton, EmptyState, Segmented } from '../../../components/settings-base';
import skillArt from '../../../media/clay/tool-skill.webp';
import { SkillEditForm } from './SkillEditForm';
import { SkillDetailView } from './SkillDetailView';
import { AutomationsSection } from './AutomationsSection';

// ==================== Skills 类型 (mirrored from SettingsPage) ====================
type SkillCategory = 'git' | 'code' | 'test' | 'docs' | 'refactor' | 'debug' | 'deploy' | 'custom';
type SkillSource = 'builtin' | 'user' | 'workspace' | 'mcp';

interface SkillInfo {
  id: string;
  path: string;
  source: SkillSource;
  metadata: {
    name: string;
    description: string;
    /** 英文描述 —— 内置技能的 SKILL.md 里都带这个字段。类型里漏了它,
     *  于是设置页只能渲染中文那份 (英文界面下技能描述全中文)。 */
    description_en?: string;
    'user-invocable'?: boolean;
    model?: string;
    effort?: 'low' | 'medium' | 'high' | 'max';
    paths?: string[];
    whenToUse?: string;
    version?: string;
    disableModelInvocation?: boolean;
    neox?: {
      category?: SkillCategory;
      aliases?: string[];
      dangerLevel?: 'safe' | 'moderate' | 'dangerous';
      allowedTools?: string[];
      arguments?: Array<{
        name: string;
        description: string;
        required?: boolean;
      }>;
    };
  };
  content: string;
  contentLength?: number;
}

/** 调用记录的一条 (与 SettingsPage 里 skillExecutionHistory 同形) */
interface SkillHistoryRow {
  id: string;
  skillId: string;
  timestamp: number;
  status: 'success' | 'error';
  duration: number;
  args?: string;
}

/** 「3 天前」这种相对时间; 超过一个月直接给日期 */
function relativeTime(ts: number, zh: boolean): string {
  const sec = Math.max(0, (Date.now() - ts) / 1000);
  if (sec < 60) return zh ? '刚刚' : 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return zh ? `${min} 分钟前` : `${min}m ago`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return zh ? `${hour} 小时前` : `${hour}h ago`;
  const day = Math.floor(hour / 24);
  if (day < 30) return zh ? `${day} 天前` : `${day}d ago`;
  return new Date(ts).toLocaleDateString(zh ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' });
}

/**
 * SkillsTab - renders skill management.
 * Extracted from SettingsPage.renderSkillsContent.
 */
/* 每组每页多少张卡。24 = 两列 × 12 行, 一屏滚一下到底; 再多就该翻页而不是滚。 */
const SKILLS_PAGE_SIZE = 24;

const SkillsTab: React.FC = () => {
  const ctx = useSettingsContext();
  const inList = !ctx.viewingSkill && !ctx.showSkillAddForm && !ctx.showSkillImportForm;
  const [importableCount, setImportableCount] = React.useState<number | null>(null);
  React.useEffect(() => {
    let alive = true;
    const api = (window as any).neox;
    if (!inList) return;
    setImportableCount(null);
    if (typeof api?.skillsDiscoverExternal !== 'function') return;
    void api.skillsDiscoverExternal()
      .then((list: Array<{ alreadyImported?: boolean }> | null) => {
        if (!alive || !Array.isArray(list)) return;
        setImportableCount(list.filter((x) => !x?.alreadyImported).length);
      })
      .catch(() => { /* 扫不动就当没有 */ });
    return () => { alive = false; };
  }, [inList]);

  /* 调用记录: 卡片右下角「用过 N 次」要用。进页面就拉一次 (同一个 IPC 调用记录弹窗也用),
   * 打开弹窗时再拉一次刷新。拉不到就当没有记录, 卡片上不显示这一行。 */
  const [historyRows, setHistoryRows] = React.useState<SkillHistoryRow[]>([]);
  React.useEffect(() => {
    let alive = true;
    const api = (window as any).neox;
    if (typeof api?.skillsGetHistory !== 'function') return;
    void api.skillsGetHistory()
      .then((list: unknown) => { if (alive && Array.isArray(list)) setHistoryRows(list as SkillHistoryRow[]); })
      .catch(() => { /* 拉不到就当没有调用记录 */ });
    return () => { alive = false; };
  }, []);
  /* 按技能 id 汇总: 次数 + 最近一次时间 */
  const usageBySkill = React.useMemo(() => {
    const m = new Map<string, { count: number; last: number }>();
    for (const r of historyRows) {
      const cur = m.get(r.skillId) ?? { count: 0, last: 0 };
      cur.count += 1;
      cur.last = Math.max(cur.last, r.timestamp);
      m.set(r.skillId, cur);
    }
    return m;
  }, [historyRows]);

  /* 三组各自的页码 (见下面 renderGroup 的说明) */
  const [groupPage, setGroupPage] = React.useState<{ builtin?: number; mine?: number; installed?: number }>({});
  /* 搜索 —— 上百个技能时, 翻页找不如直接搜 */
  const [query, setQuery] = React.useState('');
  const { language } = useI18n();
  if (ctx.viewingSkill) {
    return <SkillDetailView />;
  }
  if (ctx.showSkillAddForm || ctx.showSkillImportForm) {
    return <SkillEditForm />;
  }
  const {
    setSkillExecutionHistory,
    setShowSkillHistory,
    setShowSkillImportForm,
    resetSkillForm,
    setShowSkillAddForm,
    skillFilterSource,
    setSkillFilterSource,
    skillFilterCategory,
    setSkillFilterCategory,
    loadSkills,
    skillsLoading,
    skillsLoadFailed,
    hasManagedSkills,
    installedMetas,
    handleSkillView,
    handleSkillEdit,
    handleSkillExport,
    handleSkillDelete,
    handleSkillK4Update,
    handleSkillK4Trust,
    handleSkillK4Untrust,
    handleSkillK4Uninstall,
    skillGroups,
  } = ctx;

  const zh = language === 'zh';
  const openCreate = () => { resetSkillForm(); setShowSkillAddForm(true); };
  const openImport = () => setShowSkillImportForm(true);
  const clearFilters = () => {
    setQuery('');
    setSkillFilterSource('mine');
    setSkillFilterCategory('all');
    setGroupPage({});
  };
  const needle = query.trim().toLowerCase();
  const isInternalBench = (sk: SkillInfo) => /^bench-/i.test(sk.id);
  const matches = (sk: SkillInfo) => {
    if (isInternalBench(sk) && !needle.includes('bench')) return false;
    return !needle || [sk.id, sk.metadata?.name, sk.metadata?.description, sk.metadata?.description_en]
      .some((text) => text?.toLowerCase().includes(needle));
  };
  const groups: Record<'mine' | 'installed', SkillInfo[]> = {
    mine: skillGroups.mine.filter(matches),
    installed: skillGroups.installed.filter(matches),
  };
  const hasMatches = groups.mine.length + groups.installed.length > 0;
  const importLabel = zh ? '导入技能' : 'Import skills';
  const createLabel = zh ? '创建技能' : 'Create skill';
  const refreshLabel = zh ? '刷新技能列表' : 'Refresh skills';
  const openHistory = async () => {
    try {
      const history = await (window as any).neox.skillsGetHistory();
      if (Array.isArray(history)) {
        setSkillExecutionHistory(history);
        setHistoryRows(history as SkillHistoryRow[]);
      }
    } catch (e) {
      console.error('Failed to fetch skill history:', e);
    }
    setShowSkillHistory(true);
  };

  return (
    <div className="settings-panel-content skills-panel sk3">
      <PageTitle
        icon={skillArt}
        title={zh ? '技能' : 'Skills'}
        subtitle={zh
          ? '把常做的事存成一句命令，输入框敲 / 就能调用，Agent 也会按需自己用'
          : 'Save routine work as one command. Type / in the composer to run it; the agent also uses them when it fits.'}
      />

      {hasManagedSkills && (
        <div className="sk3-toolbar">
          <div className="sk3-management">
            <NeoxButton size="sm" leading={<Icons.Plus />} onClick={openCreate}>{createLabel}</NeoxButton>
            <NeoxButton size="sm" leading={<Icons.Download />} onClick={openImport}>
              {importLabel}{importableCount != null && importableCount > 0 && (
                <span className="sk3-available">{zh ? `（${importableCount} 个可导入）` : ` (${importableCount} available)`}</span>
              )}
            </NeoxButton>
          </div>
          <div className="sk3-filters">
            <div className="sk3-toolbar__left">
              <Segmented
                aria-label={zh ? '技能范围' : 'Skill scope'}
                value={skillFilterSource as 'mine' | 'user' | 'workspace'}
                onChange={(v) => setSkillFilterSource(v as SkillSource | 'all' | 'mine')}
                options={[
                  { value: 'mine', label: zh ? '全部' : 'All' },
                  { value: 'user', label: zh ? '所有项目' : 'All projects' },
                  { value: 'workspace', label: zh ? '仅当前项目' : 'This project only' },
                ]}
              />
              <div className="sk3-category">
                <CustomSelect
                  aria-label={zh ? '技能分类' : 'Skill category'}
                  value={skillFilterCategory}
                  onChange={(v) => setSkillFilterCategory(v as SkillCategory | 'all')}
                  options={[
                    { value: 'all', label: zh ? '所有分类' : 'All categories' },
                    { value: 'git', label: 'Git' },
                    { value: 'code', label: 'Code' },
                    { value: 'test', label: 'Test' },
                    { value: 'docs', label: 'Docs' },
                    { value: 'refactor', label: 'Refactor' },
                    { value: 'debug', label: 'Debug' },
                    { value: 'deploy', label: 'Deploy' },
                    { value: 'custom', label: 'Custom' },
                  ]}
                />
              </div>
            </div>
            {/* 搜索 —— 上百个技能时翻页不如直接搜。名字 / 命令名 / 描述 三处任一命中即可,
              * 因为用户记住的往往是"那个写小红书的", 而不是它叫什么。 */}
            <div className="sk3-toolbar__search">
              <Icons.Search />
              <input
                className="nx-bare-input"
                value={query}
                onChange={(e) => { setQuery(e.target.value); setGroupPage({}); }}
                placeholder={language === 'zh' ? '搜索技能' : 'Search skills'}
                aria-label={language === 'zh' ? '搜索技能' : 'Search skills'}
              />
              {query && (
                <button
                  type="button"
                  className="sk3-toolbar__search-clear"
                  onClick={() => { setQuery(''); setGroupPage({}); }}
                  aria-label={language === 'zh' ? '清空' : 'Clear'}
                >
                  <Icons.Close />
                </button>
              )}
            </div>
            <NeoxButton variant="ghost" size="sm" className="sk3-toolbar__refresh" onClick={loadSkills} disabled={skillsLoading} title={refreshLabel} aria-label={refreshLabel}>
              <Icons.Refresh />
            </NeoxButton>
          </div>
        </div>
      )}

      <div className="settings-list">
        {skillsLoadFailed && (
          <div role="alert" className="sk3-message">
            {zh ? '未能读取技能列表。' : 'Couldn’t load skills.'}
            <NeoxButton size="sm" onClick={loadSkills}>{zh ? '重试' : 'Retry'}</NeoxButton>
          </div>
        )}
        {skillsLoading && !hasManagedSkills ? (
          <div role="status" className="sk3-message"><Icons.Loader />{zh ? '正在读取技能…' : 'Loading skills…'}</div>
        ) : !hasManagedSkills ? (!skillsLoadFailed && (
          <EmptyState
            className="sk3-empty"
            icon={<Icons.Sparkles />}
            /* 内置仍可调用，所以不说“还没有技能”。 */
            title={zh ? '还没有自己的技能' : 'No skills of your own yet'}
            desc={importableCount && importableCount > 0
              ? (zh ? `检测到 ${importableCount} 个可以从 Claude Code / Codex 直接导入的技能。` : `Found ${importableCount} ready to import from Claude Code / Codex.`)
              : (zh ? '从 Claude Code / Codex 导入，或自己写一个。' : 'Import from Claude Code / Codex, or write your own.')}
            actions={<>
              <NeoxButton size="sm" variant="primary" leading={<Icons.Download />} onClick={openImport}>{importLabel}</NeoxButton>
              <NeoxButton size="sm" leading={<Icons.Plus />} onClick={openCreate}>{createLabel}</NeoxButton>
            </>}
          />
        )) : !hasMatches ? (
          <div className="sk3-message">
            <span role="status">{zh ? '没有符合当前条件的技能' : 'No matching skills'}</span>
            <NeoxButton size="sm" onClick={clearFilters}>{zh ? '清除筛选' : 'Clear filters'}</NeoxButton>
          </div>
        ) : (() => {
          const renderRow = (skill: SkillInfo) => {
            const k4Meta = installedMetas[skill.id];
            const isLimited = k4Meta?.trustLevel === 'limited';
            const isTrusted = k4Meta?.trustLevel === 'trusted';
            const slashInvocable = skill.metadata['user-invocable'] !== false;
            /* 调用次数 + 最近一次 —— 来自调用记录 (historyRows), 没有记录就不显示 */
            const usage = usageBySkill.get(skill.id);
            return (
              <article key={skill.id} className="sk3-card">
                <button type="button" className="sk3-card__view" onClick={() => handleSkillView(skill)}
                  aria-label={zh ? `查看 ${skill.metadata?.name || skill.id} 详情` : `View ${skill.metadata?.name || skill.id} details`}>
                  <span className="sk3-card__top">
                    {skill.metadata?.name && skill.metadata.name !== skill.id && /[^\x00-\x7f]/.test(skill.metadata.name)
                      && <span className="sk3-card__name">{skill.metadata.name}</span>}
                    <span className="sk3-card__cmd">{slashInvocable ? `/${skill.id}` : skill.id}</span>
                    {/* 来源说人话: 设计稿三档 我的 / 商店 / 项目; 不能斜杠调的系统技能单独标「系统」。
                      * 悬停提示保留 "不能用斜杠命令调用" 的解释 */}
                    <span
                      className="sk3-chip"
                      title={!slashInvocable
                        ? (language === 'zh' ? '不能用斜杠命令调用, 由对应页面的按钮触发' : 'Not a slash command — triggered from its own page')
                        : undefined}
                    >
                      {!slashInvocable
                        ? (language === 'zh' ? '系统' : 'System')
                        : k4Meta
                          ? (language === 'zh' ? '商店' : 'Store')
                          : skill.source === 'workspace'
                            ? (language === 'zh' ? '项目' : 'Project')
                            : skill.source === 'mcp' ? 'MCP' : (language === 'zh' ? '我的' : 'Mine')}
                    </span>
                  </span>
                  {/* 描述: 单行 ellipsis。两份描述按语言取, 任一存在即显示; 截断部分靠 title 兜底 */}
                  {(() => {
                    const desc = language === 'zh'
                      ? (skill.metadata?.description ?? skill.metadata?.description_en)
                      : (skill.metadata?.description_en ?? skill.metadata?.description);
                    return desc ? <span className="sk3-card__desc" title={desc}>{desc}</span> : null;
                  })()}
                  {/* 底行: 左边分类 / 版本 / 信任状态 (小字); 右边「用过 N 次 · X 前」—— 只有有调用记录才出 */}
                  <span className="sk3-card__foot">
                    <span className="sk3-card__meta">
                      {/* custom 是"没分类"的默认值, 每张卡都挂一枚 CUSTOM 只是噪音 */}
                      {skill.metadata?.neox?.category && skill.metadata.neox.category !== 'custom' && (
                        <span>{skill.metadata?.neox.category}</span>
                      )}
                      {k4Meta?.installedVersion && k4Meta.installedVersion !== 'unknown' && (
                        <span>v{k4Meta.installedVersion}</span>
                      )}
                      {k4Meta && (
                        <span
                          className={`sk3-card__tag ${isLimited ? 'is-limited' : 'is-trusted'}`}
                          title={isLimited
                            ? (language === 'zh' ? '只能调用它自己声明的工具' : 'Can only call the tools it declares')
                            : (language === 'zh' ? '可以调用任意工具' : 'Can call any tool')}
                        >
                          {isLimited
                            ? (language === 'zh' ? '受限' : 'limited')
                            : (language === 'zh' ? '不受限' : 'trusted')}
                        </span>
                      )}
                    </span>
                    {usage && (
                      <span className="sk3-card__usage">
                        {language === 'zh'
                          ? `用过 ${usage.count} 次 · ${relativeTime(usage.last, true)}`
                          : `Used ${usage.count}× · ${relativeTime(usage.last, false)}`}
                      </span>
                    )}
                  </span>
                </button>
                <div className="sk3-card__acts">
                  {skill.source !== 'builtin' && (
                    <button
                      className="skill-action-btn edit"
                      onClick={() => handleSkillEdit(skill)}
                      title={language === 'zh' ? '编辑' : 'Edit'}
                    >
                      <Icons.Edit />
                    </button>
                  )}
                  <button
                    className="skill-action-btn export"
                    onClick={() => handleSkillExport(skill)}
                    title={language === 'zh' ? '导出' : 'Export'}
                  >
                    <Icons.Export />
                  </button>
                  {skill.source !== 'builtin' && !k4Meta && (
                    <button
                      className="skill-action-btn delete"
                      onClick={() => handleSkillDelete(skill.id, skill.source)}
                      title={language === 'zh' ? '删除' : 'Delete'}
                    >
                      <Icons.Delete />
                    </button>
                  )}
                  {k4Meta && (
                    <>
                      {k4Meta.source?.url && (
                        <button
                          className="skill-action-btn update"
                          onClick={() => handleSkillK4Update(skill.id)}
                          title={language === 'zh' ? '检查更新' : 'Check for update'}
                        >
                          <Icons.Refresh />
                        </button>
                      )}
                      {isLimited && (
                        <button
                          className="skill-action-btn trust"
                          onClick={() => handleSkillK4Trust(skill.id)}
                          title={language === 'zh' ? '信任 (允许调任意工具)' : 'Trust (allow any tool)'}
                        >
                          <Icons.Check />
                        </button>
                      )}
                      {isTrusted && (
                        <button
                          className="skill-action-btn untrust"
                          onClick={() => handleSkillK4Untrust(skill.id)}
                          title={language === 'zh' ? '撤销信任' : 'Untrust'}
                        >
                          <Icons.Close />
                        </button>
                      )}
                      <button
                        className="skill-action-btn delete"
                        onClick={() => handleSkillK4Uninstall(skill.id)}
                        title={language === 'zh' ? '卸载' : 'Uninstall'}
                      >
                        <Icons.Delete width={16} height={16} />
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          };

          const renderGroup = (key: 'mine' | 'installed', label: string) => {
            const all = groups[key];
            if (all.length === 0) return null;
            const page = groupPage[key] ?? 0;
            const pages = Math.max(1, Math.ceil(all.length / SKILLS_PAGE_SIZE));
            /* 过滤/切换来源后原页码可能越界 —— 夹回最后一页, 不然会显示空白一页 */
            const cur = Math.min(page, pages - 1);
            const slice = all.slice(cur * SKILLS_PAGE_SIZE, (cur + 1) * SKILLS_PAGE_SIZE);
            return (
              <div className="sk3-group" key={key}>
                <h4 className="sk3-group__title">
                  {label}
                  <span className="sk3-group__count">{all.length}</span>
                </h4>
                <div className="sk3-grid">{slice.map(renderRow)}</div>
                {pages > 1 && (
                  <div className="sk3-pager">
                    <button
                      className="sk3-pager__btn"
                      disabled={cur === 0}
                      onClick={() => setGroupPage((p) => ({ ...p, [key]: cur - 1 }))}
                      aria-label={language === 'zh' ? '上一页' : 'Previous page'}
                    >
                      <Icons.ChevronDown width={16} height={16} style={{ transform: 'rotate(90deg)' }} />
                    </button>
                    <span className="sk3-pager__label">
                      {cur + 1} / {pages}
                    </span>
                    <button
                      className="sk3-pager__btn"
                      disabled={cur >= pages - 1}
                      onClick={() => setGroupPage((p) => ({ ...p, [key]: cur + 1 }))}
                      aria-label={language === 'zh' ? '下一页' : 'Next page'}
                    >
                      <Icons.ChevronDown width={16} height={16} style={{ transform: 'rotate(-90deg)' }} />
                    </button>
                  </div>
                )}
              </div>
            );
          };

          return (
            <>
              {renderGroup('mine', language === 'zh' ? '我的' : 'My Skills')}
              {renderGroup('installed', language === 'zh' ? '商店装的' : 'Installed from Store')}
              {/* 内置分组整个删掉 —— 数据源已经滤掉 builtin, 这里再留一个分支只会误导
                * 下一个人以为"某些情况下会显示"。 */}
            </>
          );
        })()}
      </div>

      <AutomationsSection zh={zh} />

      {/* 调用记录入口: 列表下面一个安静的钴蓝文字链接 (原在页头, 挪到这里) */}
      {!skillsLoading && (
        <div className="sk3-footer">
          {!hasManagedSkills && !skillsLoadFailed && (
            <button type="button" className="sk3-link" onClick={loadSkills}>{refreshLabel}</button>
          )}
          <button type="button" className="sk3-link" onClick={() => void openHistory()}>
            {zh ? '调用记录 →' : 'Invocation history →'}
          </button>
        </div>
      )}
    </div>
  );
};

export default SkillsTab;
