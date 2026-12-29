import React, { useMemo, useState } from 'react';
import { useAppStore } from '../../../../state/appStore';
import {
  THEME_PACKS,
  CATEGORY_INFO,
  packsByCategory,
  type ThemePack,
  type ThemePackCategory,
} from '../../../../state/themePacks';
import {
  useMotionPreference,
  useMotionDetails,
  useComposerRing,
  isMotionAutoDowngraded,
  detectWeakMachine,
  DEFAULT_MOTION_DETAILS,
  type MotionMode,
  type MotionSpeed,
  type MotionChannel,
} from '../../../state/motionPreferences';
import { useI18n, setGlobalLanguage } from '../../../hooks/useI18n';
import { useIsAdvancedLevel } from '../../../state/settingsLevel';
import Icons from '../../../components/Icons';
import { PageTitle } from '../../../components/settings-base';
import { ThemePackThumb } from './ThemePackThumb';
import { appearanceRadio } from './appearanceRadio';
import { useWorkspaceLayoutPreference, type WorkspaceLayout } from '../../../state/workspaceLayoutPreference';
import { GLASS_TINTS, GLASS_TINT_LABEL, GLASS_TINT_SWATCH, useGlassTint, type GlassTint, CARD_GLASS_LEVELS, CARD_GLASS_LABEL, useCardGlass } from '../../../state/glassTint';
import './ThemeTab.css';
import './ThemeTab.clay.css';

const ORDERED_CATEGORIES: ThemePackCategory[] = ['basic', 'classic', 'ink', 'aurora', 'cyber'];

const TINT_SWATCH = GLASS_TINT_SWATCH;


/* 一张主题包卡片 */
const ThemePackCard: React.FC<{
  pack: ThemePack;
  isActive: boolean;
  isHovered: boolean;
  onClick: () => void;
  onHover: (pack: ThemePack | null) => void;
  language: 'zh' | 'en';
}> = ({ pack, isActive, onClick, onHover, language }) => {
  const labelColor = pack.mode === 'dark' || pack.swatch[2].toLowerCase() === pack.swatch[0].toLowerCase()
    ? '#ffffff'
    : '#1f2a37';
  return (
    <button
      type="button"
      className={`theme-pack-card ${isActive ? 'is-active' : ''}`}
      onClick={onClick}
      onMouseEnter={() => onHover(pack)}
      onMouseLeave={() => onHover(null)}
      aria-pressed={isActive}
    >
      <div
        className="theme-pack-card__art"
        style={{
          '--pack-bg': pack.swatch[0],
          '--pack-mid': pack.swatch[1],
          '--pack-accent': pack.swatch[2],
          '--pack-label': labelColor,
        } as React.CSSProperties}
      >
        {/* 卡内: 底色渐变 + 主题 motif (SVG 简笔画) + 选中角标. 主题名走卡下方. */}
        <div className="theme-pack-card__gradient" />
        <ThemePackThumb packId={pack.id} />
        {isActive && (
          <div className="theme-pack-card__badge">{language === 'zh' ? '当前' : 'Current'}</div>
        )}
      </div>
      <div className="theme-pack-card__name">{language === 'zh' ? pack.name.zh : pack.name.en}</div>
      <div className="theme-pack-card__tagline">{language === 'zh' ? pack.tagline.zh : pack.tagline.en}</div>
    </button>
  );
};

const ThemeTab: React.FC = () => {
  const { language } = useI18n();
  const {
    themePackId,
    setThemePack,
    themeAppearanceMode,
    setThemeAppearanceMode,
  } = useAppStore();

  /* 动效档位 —— 设备级偏好, 不跟账号走 (见 motionPreferences.ts) */
  const isAdvancedLevel = useIsAdvancedLevel();
  const [workspaceLayout, setWorkspaceLayout] = useWorkspaceLayoutPreference();
  const [motion, setMotion] = useMotionPreference();
  const [motionDetails, patchMotionDetails, resetMotionDetails] = useMotionDetails();
  const [composerRing, setComposerRing] = useComposerRing();
  const [previewTick, setPreviewTick] = useState(0);
  const motionCustomized = motionDetails.speed !== DEFAULT_MOTION_DETAILS.speed
    || !motionDetails.page
    || !motionDetails.composer
    || !motionDetails.popover
    || !motionDetails.micro
    || !motionDetails.shell
    || !composerRing;
  const [tint, setTint] = useGlassTint();
  const [cardGlass, setCardGlass] = useCardGlass();
  const isMacPlatform = typeof document !== 'undefined' && document.documentElement.getAttribute('data-platform') === 'darwin';
  /* 低配机首启会被自动降一档 (standard)。降了要说出来, 不能静默 ——
     用户得知道"现在不是最丝滑档", 并且能自己切回去。 */
  const autoDowngraded = isMotionAutoDowngraded();
  const weakMachine = detectWeakMachine();

  /* hover 用于将来 mini 缩略图预览, 暂时只保留状态 (不影响渲染) */
  const [hoverPack, setHoverPack] = useState<ThemePack | null>(null);

  const grouped = useMemo(() => packsByCategory(THEME_PACKS), []);
  const zh = language === 'zh';

  /* 默认露出的组: 基础 + 当前主题所在组 (当前在基础里就露排第二的那组); 其余点「更多主题」 */
  const [showAllThemes, setShowAllThemes] = useState(false);
  const currentCategory = THEME_PACKS.find((p) => p.id === themePackId)?.category;
  const defaultCategories: ThemePackCategory[] = ['basic', currentCategory && currentCategory !== 'basic' ? currentCategory : ORDERED_CATEGORIES[1]];
  const visibleCategories = showAllThemes ? ORDERED_CATEGORIES : ORDERED_CATEGORIES.filter((c) => defaultCategories.includes(c));
  const hiddenCount = ORDERED_CATEGORIES.filter((c) => !defaultCategories.includes(c)).reduce((n, c) => n + grouped[c].length, 0);

  return (
    <div className="settings-panel-content th3">
      <PageTitle
        title={zh ? '外观' : 'Appearance'}
        subtitle={zh ? '语言、布局、主题与动效' : 'Language, layout, theme and motion'}
      />

      <div className="settings-list">
        {/* 全局一组: 语言 / 界面结构 / 外观模式 (UI 3.0 set-appearance3) */}
        <div className="theme-surface-group th3-group">
        <div className="theme-surface-card" id="setting-language">
          <span className="th3-ico" aria-hidden="true"><Icons.Globe /></span>
          <div className="theme-surface-card__copy">
            <div className="theme-surface-card__title">{zh ? '语言' : 'Language'}</div>
            <div className="theme-surface-card__desc">
              {zh ? '界面和 AI 回复一起切。' : 'Switches the interface and the AI replies together.'}
            </div>
          </div>
          <div className="theme-surface-toggle" role="radiogroup" aria-label={zh ? '语言' : 'Language'}>
            {([['zh', '中文'], ['en', 'EN']] as Array<['zh' | 'en', string]>).map(([v, label]) => (
              <button
                key={v}
                type="button"
                {...appearanceRadio(language === v)}
                className={`theme-surface-toggle__btn${language === v ? ' is-active' : ''}`}
                onClick={() => setGlobalLanguage(v)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* 「桌面伙伴」(猫 / 柯基) 已并进「宠物」页, 跟开源桌宠放在同一个选择里。 */}

        <div className="theme-surface-card" id="setting-workspace-layout">
          <span className="th3-ico" aria-hidden="true"><Icons.Split /></span>
          <div className="theme-surface-card__copy">
            <div className="theme-surface-card__title">{zh ? '工作区布局' : 'Workspace layout'}</div>
            <div className="theme-surface-card__desc">
              {zh ? '调整主界面和 Surface 的边缘，不改变背景或分栏方式。' : 'Changes the edges of the main view and Surface without changing their backgrounds or arrangement.'}
            </div>
          </div>
          <div className="theme-surface-toggle" role="radiogroup" aria-label={zh ? '工作区布局' : 'Workspace layout'}>
            {(['edge', 'cards'] as const satisfies readonly WorkspaceLayout[]).map((layout) => (
              <button
                key={layout}
                type="button"
                {...appearanceRadio(workspaceLayout === layout)}
                className={`theme-surface-toggle__btn${workspaceLayout === layout ? ' is-active' : ''}`}
                onClick={() => setWorkspaceLayout(layout)}
              >
                {layout === 'edge' ? (zh ? '贴边' : 'Flush') : (zh ? '卡片' : 'Cards')}
              </button>
            ))}
          </div>
        </div>

        <div className="theme-surface-card">
          <span className="th3-ico" aria-hidden="true"><Icons.Sun /></span>
          <div className="theme-surface-card__copy">
            <div className="theme-surface-card__title">{zh ? '外观模式' : 'Appearance'}</div>
            <div className="theme-surface-card__desc">
              {themeAppearanceMode === 'auto'
                ? (zh ? '按本地时间自动切明暗，6:00–18:00 用浅色。' : 'Follows local time — light from 6:00 to 18:00.')
                : (zh ? '固定用下面选中的主题。' : 'Always uses the theme picked below.')}
            </div>
          </div>
          <div className="theme-surface-toggle" role="radiogroup" aria-label={zh ? '外观模式' : 'Appearance'}>
            <button
              type="button"
              {...appearanceRadio(themeAppearanceMode === 'auto')}
              className={`theme-surface-toggle__btn${themeAppearanceMode === 'auto' ? ' is-active' : ''}`}
              onClick={() => setThemeAppearanceMode('auto')}
            >
              {zh ? '自动' : 'Auto'}
            </button>
            <button
              type="button"
              {...appearanceRadio(themeAppearanceMode === 'manual')}
              className={`theme-surface-toggle__btn${themeAppearanceMode === 'manual' ? ' is-active' : ''}`}
              onClick={() => setThemeAppearanceMode('manual')}
            >
              {zh ? '手动' : 'Manual'}
            </button>
          </div>
        </div>
        </div>

        <div className="theme-appearance-head th3-head">
          <div className="theme-appearance-head__copy">
            <h3>{zh ? '主题' : 'Theme'}</h3>
          </div>
        </div>

        {visibleCategories.map((cat) => {
          const packs = grouped[cat];
          if (!packs.length) return null;
          const meta = CATEGORY_INFO[cat];
          return (
            <div key={cat} className={`theme-pack-category${themeAppearanceMode === 'auto' ? ' is-auto-dimmed' : ''}`}>
              <div className="theme-pack-category__head">
                <span className="theme-pack-category__title">{zh ? meta.zh : meta.en}</span>
                <span className="theme-pack-category__subtitle">
                  {themeAppearanceMode === 'auto'
                    ? (zh ? '点选任意主题会切到「手动」' : 'Picking a theme switches to Manual')
                    : (zh ? meta.subtitle.zh : meta.subtitle.en)}
                </span>
              </div>
              <div className="theme-pack-grid">
                {packs.map((pack) => (
                  <ThemePackCard
                    key={pack.id}
                    pack={pack}
                    isActive={themePackId === pack.id}
                    isHovered={hoverPack?.id === pack.id}
                    onClick={() => setThemePack(pack.id)}
                    onHover={setHoverPack}
                    language={language}
                  />
                ))}
              </div>
            </div>
          );
        })}
        {/* 11-28 晚: 黑玻璃 / 白玻璃下多一行「背景配色」(纯色 / 黑金 / 深海 …), 两块大板底下的固定光晕 */}
        {(themePackId === 'obsidian' || themePackId === 'frost') && (
          <div className="theme-surface-group th3-group">
            <div className="theme-surface-card th3-tint">
              <span className="th3-ico" aria-hidden="true"><Icons.Palette /></span>
              <div className="theme-surface-card__copy">
                <div className="theme-surface-card__title">{zh ? '背景配色' : 'Backdrop'}</div>
              </div>
              <div className="th3-tints" role="radiogroup" aria-label={zh ? '背景配色' : 'Backdrop'}>
                {GLASS_TINTS.map((t) => {
                  const mode = themePackId === 'obsidian' ? 'dark' : 'light';
                  const label = GLASS_TINT_LABEL[mode][t];
                  return (
                    <button key={t} type="button" {...appearanceRadio(tint === t)} className={`th3-tint-btn${tint === t ? ' is-active' : ''}`}
                      onClick={() => setTint(t)} title={zh ? label.zh : label.en}>
                      <i style={{ background: TINT_SWATCH[mode][t] }} />
                      <span>{zh ? label.zh : label.en}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            {/* 12-06: 卡片透明 —— mac 黑玻璃才有系统模糊可透 (别处透了只是发灰, 不出这一行) */}
            {themePackId === 'obsidian' && isMacPlatform && (
              <div className="theme-surface-card">
                <span className="th3-ico" aria-hidden="true"><Icons.Eye /></span>
                <div className="theme-surface-card__copy">
                  <div className="theme-surface-card__title">{zh ? '卡片透明' : 'Panel transparency'}</div>
                </div>
                <div className="theme-surface-toggle" role="radiogroup" aria-label={zh ? '卡片透明' : 'Panel transparency'}>
                  {CARD_GLASS_LEVELS.map((v) => (
                    <button key={v} type="button" {...appearanceRadio(cardGlass === v)}
                      className={`theme-surface-toggle__btn${cardGlass === v ? ' is-active' : ''}`}
                      onClick={() => setCardGlass(v)}>
                      {zh ? CARD_GLASS_LABEL[v].zh : CARD_GLASS_LABEL[v].en}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        {hiddenCount > 0 && (
          <button type="button" className="theme-more-toggle" onClick={() => setShowAllThemes((v) => !v)}>
            {showAllThemes
              ? (zh ? '收起' : 'Show fewer')
              : (zh ? `更多主题 (${hiddenCount})` : `More themes (${hiddenCount})`)}
          </button>
        )}

        {/* ───── 动效与质感 ───── */}
        <div id="setting-motion-detail">
        <div className="th3-section-head">
          <div className="th3-section-title">{zh ? '动效与质感' : 'Motion & transitions'}</div>
          <div className="th3-section-actions">
            {motionCustomized && (
              <button
                type="button"
                className="th3-reset-link"
                onClick={() => {
                  resetMotionDetails();
                  setComposerRing(true);
                  setPreviewTick((n) => n + 1);
                }}
              >
                {zh ? '恢复默认' : 'Reset'}
              </button>
            )}
            <button
              type="button"
              className="th3-preview-btn"
              onClick={() => setPreviewTick((n) => n + 1)}
              disabled={motion === 'off'}
              title={zh ? '预览当前动效节奏与曲线' : 'Preview current curve & tempo'}
            >
              <svg
                key={previewTick}
                className={`th3-preview-ico${previewTick > 0 && motion !== 'off' ? ' is-playing' : ''}`}
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 18.5C9.5 18.5 9.5 5.5 20 5.5" />
                <path d="M16.5 5.5H20V9" />
              </svg>
              <span>{zh ? '预览曲线' : 'Preview'}</span>
            </button>
          </div>
        </div>
        <div className="theme-surface-group th3-group">
          <div className="theme-surface-card">
            <span className="th3-ico" aria-hidden="true"><Icons.Zap /></span>
            <div className="theme-surface-card__copy">
              <div className="theme-surface-card__title">{zh ? '全局动效档位' : 'Motion preset'}</div>
              <div className="theme-surface-card__desc">
                {autoDowngraded
                  ? (zh
                    ? `已按本机硬件自动选择「标准」（${weakMachine.reason}），可手动切到「丝滑」开启全部微交互。`
                    : `Auto-selected Standard for this machine (${weakMachine.reason}). Pick Silk to enable all motion.`)
                  : (zh
                    ? '所有转场统一走 GPU 合成层 60fps；系统开启「减弱动态效果」时以系统为准。'
                    : 'All transitions run on the GPU compositor at 60fps; system Reduce Motion always takes priority.')}
              </div>
            </div>
            <div className="theme-surface-toggle" role="radiogroup" aria-label={zh ? '全局动效档位' : 'Motion preset'}>
              {([
                ['off', zh ? '关闭' : 'Off'],
                ['standard', zh ? '标准' : 'Standard'],
                ['silk', zh ? '丝滑' : 'Silk'],
              ] as Array<[MotionMode, string]>).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  {...appearanceRadio(motion === mode)}
                  className={`theme-surface-toggle__btn${motion === mode ? ' is-active' : ''}`}
                  onClick={() => { setMotion(mode); setPreviewTick((n) => n + 1); }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* 动效节奏: 调节全站转场/弹层/输入框位移动画倍率 */}
          <div className={`theme-surface-card${motion === 'off' ? ' is-motion-dimmed' : ''}`}>
            <span className="th3-ico" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="13" r="7.5" />
                <path d="M12 13 15.6 9.4M9.5 3h5M12 3v2.5" />
              </svg>
            </span>
            <div className="theme-surface-card__copy">
              <div className="theme-surface-card__title">{zh ? '动效节奏' : 'Tempo'}</div>
              <div className="theme-surface-card__desc">
                {zh ? '统一调节页面切换、浮层弹出与输入框落底的速度感。' : 'Adjusts the tempo of page transitions, popovers, and composer glide.'}
              </div>
            </div>
            <div className="theme-surface-toggle" role="radiogroup" aria-label={zh ? '动效节奏' : 'Tempo'}>
              {([
                ['snappy', zh ? '轻快' : 'Snappy'],
                ['normal', zh ? '均衡' : 'Balanced'],
                ['gentle', zh ? '舒缓' : 'Gentle'],
              ] as Array<[MotionSpeed, string]>).map(([spd, label]) => (
                <button
                  key={spd}
                  type="button"
                  disabled={motion === 'off'}
                  {...appearanceRadio(motionDetails.speed === spd)}
                  className={`theme-surface-toggle__btn${motionDetails.speed === spd ? ' is-active' : ''}`}
                  onClick={() => { patchMotionDetails({ speed: spd }); setPreviewTick((n) => n + 1); }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* 细致分项动画开关: 每一类动画均可独立开关，实时生效 */}
          {([
            {
              key: 'page' as MotionChannel,
              title: zh ? '页面与页签切换' : 'Page & tab transitions',
              desc: zh ? '插件、定时任务、成品架、设置页签之间的平滑淡入位移。' : 'Smooth slide-and-fade transitions across pages and settings tabs.',
              icon: (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3.5" y="4.5" width="17" height="15" rx="2.6" />
                  <path d="M9.5 4.5v15M13 10l2.5 2-2.5 2" />
                </svg>
              ),
            },
            {
              key: 'composer' as MotionChannel,
              title: zh ? '输入框落底与指令形变' : 'Composer glide & token morph',
              desc: zh ? '首页首条发送时输入框 GPU 落底滑移，以及 /target 等指令令牌形变。' : 'GPU FLIP glide from home to timeline and inline command token morphs.',
              icon: (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3.5" y="13.5" width="17" height="6.5" rx="2.5" />
                  <path d="M12 4v6.5M9.2 8.2 12 11l2.8-2.8" />
                </svg>
              ),
            },
            {
              key: 'popover' as MotionChannel,
              title: zh ? '菜单与浮层弹出' : 'Menus & popovers',
              desc: zh ? '/ 指令菜单、模型选择器、加号菜单与通知中心的弹性显隐。' : 'Smooth entrance for slash menu, model picker, plus menu, and popovers.',
              icon: (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="4" y="4.5" width="16" height="11" rx="2.6" />
                  <path d="M8 9h8M8 12.2h5M9.5 19.5h5" />
                </svg>
              ),
            },
            {
              key: 'micro' as MotionChannel,
              title: zh ? '按压回弹与胶囊微动效' : 'Press feedback & micro-motion',
              desc: zh ? '按钮按下回弹、首页快捷胶囊轻抬与药丸进场反馈。' : 'Button press spring, starter pill hover lift, and pill entrance motion.',
              icon: (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="3.2" />
                  <path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6.2 6.2l1.6 1.6M16.2 16.2l1.6 1.6" />
                </svg>
              ),
            },
            {
              key: 'shell' as MotionChannel,
              title: zh ? '侧栏、分栏与模式切换' : 'Sidebar, surface & mode transitions',
              desc: zh ? '侧栏收放、右侧工作台展开与 Work / Code 切换时的柔滑淡入。' : 'Smooth transitions when toggling sidebar, Surface panel, or workspace mode.',
              icon: (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3.5" y="4.5" width="17" height="15" rx="2.6" />
                  <path d="M9 4.5v15M15.5 4.5v15" />
                </svg>
              ),
            },
          ]).map((row) => {
            const on = motionDetails[row.key];
            return (
              <div key={row.key} className={`theme-surface-card${motion === 'off' ? ' is-motion-dimmed' : ''}`}>
                <span className="th3-ico" aria-hidden="true">{row.icon}</span>
                <div className="theme-surface-card__copy">
                  <div className="theme-surface-card__title">{row.title}</div>
                  <div className="theme-surface-card__desc">{row.desc}</div>
                </div>
                <div className="theme-surface-toggle" role="radiogroup" aria-label={row.title}>
                  {([[true, zh ? '开' : 'On'], [false, zh ? '关' : 'Off']] as Array<[boolean, string]>).map(([val, label]) => (
                    <button
                      key={String(val)}
                      type="button"
                      disabled={motion === 'off'}
                      {...appearanceRadio(on === val)}
                      className={`theme-surface-toggle__btn${on === val ? ' is-active' : ''}`}
                      onClick={() => patchMotionDetails({ [row.key]: val })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}

          <div className={`theme-surface-card${motion === 'off' ? ' is-motion-dimmed' : ''}`}>
            <span className="th3-ico" aria-hidden="true"><Icons.Sparkles /></span>
            <div className="theme-surface-card__copy">
              <div className="theme-surface-card__title">{zh ? '生成时输入框流光' : 'Composer glow while running'}</div>
              <div className="theme-surface-card__desc">
                {zh ? 'Agent 执行任务时输入框外缘的呼吸流光效果。' : 'Subtle animated border glow around the composer while generating.'}
              </div>
            </div>
            <div className="theme-surface-toggle" role="radiogroup" aria-label={zh ? '生成时输入框流光' : 'Composer glow while running'}>
              {([[true, zh ? '开' : 'On'], [false, zh ? '关' : 'Off']] as Array<[boolean, string]>).map(([on, label]) => (
                <button
                  key={String(on)}
                  type="button"
                  disabled={motion === 'off'}
                  {...appearanceRadio(composerRing === on)}
                  className={`theme-surface-toggle__btn${composerRing === on ? ' is-active' : ''}`}
                  onClick={() => setComposerRing(on)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
};

export default ThemeTab;
