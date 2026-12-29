/**
 * SkydiveTab — 设置 → 语音操控 (Skydive) 专属配置页 (Wave 6 · SD-036 / SD-105 / SD-204)
 *
 * 严格遵循 Clay 设置页设计语言：.nx-card / .nx-row / .nx-segmented / 无嵌套灰框
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../../hooks/useI18n';
import {
  PageTitle,
  Section,
  SectionTitle,
  SettingsCard,
  SettingsRow,
  SwitchRow,
  Segmented,
  NeoxButton,
} from '../../../components/settings-base';
import { dispatchHint, dispatchOpFailed } from '../../../components/notifyEvents';
import Icons from '../../../components/Icons';
import './BrowserTab.clay.css';

type SkydiveMode = 'control' | 'guide' | 'ask';
type SpeedTier = 'default' | 'fastest' | 'careful';
type NarrationStyle = 'concise' | 'guided' | 'silent';
type OverlaySkin = 'aurora' | 'classic';

interface SkydiveConfigView {
  mode: SkydiveMode;
  speedTier: SpeedTier;
  narration: NarrationStyle;
  overlaySkin: OverlaySkin;
  privacyMaskEnabled: boolean;
  blockedApps: string[];
  takeoverMoveThresholdPx: number;
  confirmTimeoutMs: number;
  locale: 'zh' | 'en';
}

interface SkydiveAuditItem {
  id: string;
  ts: number;
  kind: string;
  transcript?: string;
  detail: string;
  app?: string;
  latencyMs?: number;
}

const AUDIT_KIND_LABEL: Record<string, [string, string]> = {
  session_start: ['启动操控', 'Session started'],
  session_stop: ['结束操控', 'Session stopped'],
  emergency_stop: ['0ms 急停', 'Emergency stop'],
  mouse_takeover: ['鼠标接管', 'Mouse takeover'],
  confirm_approved: ['高风险已放行', 'Action approved'],
  confirm_rejected: ['高风险已拒绝', 'Action rejected'],
  confirm_timeout: ['确认超时', 'Confirmation timed out'],
  privacy_mask: ['触发隐私遮蔽', 'Privacy mask activated'],
  dispatch: ['指令执行', 'Command dispatched'],
  barge_in: ['语音插话打断', 'Voice barge-in'],
};
function formatAuditKind(kind: string, zh: boolean): string {
  const hit = AUDIT_KIND_LABEL[kind];
  if (hit) return zh ? hit[0] : hit[1];
  return kind.replace(/_/g, ' ');
}

const DEFAULT_CFG: SkydiveConfigView = {
  mode: 'control',
  speedTier: 'default',
  narration: 'concise',
  overlaySkin: 'aurora',
  privacyMaskEnabled: true,
  blockedApps: [],
  takeoverMoveThresholdPx: 36,
  confirmTimeoutMs: 15_000,
  locale: 'zh',
};

const Glyph: React.FC<{ d: string }> = ({ d }) => (
  <span className="nx-row-glyph" aria-hidden="true">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  </span>
);

const G_MIC = 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM19 10v2a7 7 0 0 1-14 0v-2M12 19v3';
const G_BOLT = 'M13 2 3 14h9l-1 8 10-12h-9l1-8Z';
const G_SPEAK = 'M11 5 6 9H2v6h4l5 4V5ZM15.5 8.5a5 5 0 0 1 0 7M19 5a9.5 9.5 0 0 1 0 14';
const G_SPARK = 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z';
const G_SHIELD = 'M12 2 4 5v6c0 5.2 3.4 9.9 8 11 4.6-1.1 8-5.8 8-11V5l-8-3Z';
const G_MOUSE = 'M12 2a6 6 0 0 0-6 6v8a6 6 0 0 0 12 0V8a6 6 0 0 0-6-6ZM12 6v4';
const G_BLOCK = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM5.6 5.6l12.8 12.8';

export const SkydiveTab: React.FC = () => {
  const { language } = useI18n();
  const zh = language === 'zh';
  const api = (window as any).neox;

  const [cfg, setCfg] = useState<SkydiveConfigView>(DEFAULT_CFG);
  const [phase, setPhase] = useState<string>('idle');
  const [active, setActive] = useState<boolean>(false);
  const [draftApp, setDraftApp] = useState('');
  const [audit, setAudit] = useState<SkydiveAuditItem[]>([]);
  const [permState, setPermState] = useState<{ usable: boolean; screenRecording: boolean; degraded: boolean } | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      const [c, s, log, perm] = await Promise.all([
        api?.skydiveGetConfig?.(),
        api?.skydiveGetState?.(),
        api?.skydiveAuditLog?.(12),
        api?.computerUseCheckAccess?.(),
      ]);
      if (c && typeof c === 'object') setCfg({ ...DEFAULT_CFG, ...c });
      if (s && typeof s === 'object') {
        setActive(Boolean(s.active));
        setPhase(String(s.phase || 'idle'));
      }
      if (Array.isArray(log)) setAudit([...log].reverse());
      if (perm && typeof perm === 'object') {
        setPermState({
          usable: Boolean(perm.usable),
          screenRecording: Boolean(perm.screenRecording),
          degraded: Boolean(perm.degraded),
        });
      }
    } catch { /* ignore */ }
  }, [api]);

  useEffect(() => {
    void refreshAll();
    const off = typeof api?.onSkydiveState === 'function'
      ? api.onSkydiveState((snap: any) => {
          if (!snap) return;
          setActive(Boolean(snap.active));
          setPhase(String(snap.phase || 'idle'));
        })
      : undefined;
    return () => { off?.(); };
  }, [api, refreshAll]);

  const patchConfig = useCallback(async (patch: Partial<SkydiveConfigView>) => {
    const next = { ...cfg, ...patch };
    setCfg(next);
    try {
      await api?.skydiveSetConfig?.(patch);
    } catch (err: any) {
      dispatchOpFailed({ op: zh ? '保存语音操控配置' : 'Save Skydive config', message: err?.message ?? String(err) });
    }
  }, [api, cfg, zh]);

  const addBlockedApp = useCallback(() => {
    const name = draftApp.trim();
    if (!name) return;
    if (cfg.blockedApps.some((a) => a.toLowerCase() === name.toLowerCase())) {
      setDraftApp('');
      return;
    }
    const nextList = [...cfg.blockedApps, name];
    setDraftApp('');
    void patchConfig({ blockedApps: nextList });
  }, [cfg.blockedApps, draftApp, patchConfig]);

  const removeBlockedApp = useCallback((name: string) => {
    void patchConfig({ blockedApps: cfg.blockedApps.filter((a) => a !== name) });
  }, [cfg.blockedApps, patchConfig]);

  const launchPill = useCallback(async () => {
    try {
      const res = await api?.skydiveToggle?.(true);
      const isNowOpen = res?.visible !== false;
      dispatchHint(
        isNowOpen
          ? (zh ? '已启动 Skydive 悬浮指挥条并进入监听就绪态' : 'Skydive floating pill started and ready')
          : (zh ? '已关闭 Skydive 悬浮指挥条' : 'Skydive floating pill closed'),
        isNowOpen ? 'success' : 'info',
      );
      void refreshAll();
    } catch (err: any) {
      dispatchOpFailed({ op: zh ? '切换 Skydive 悬浮条' : 'Toggle Skydive pill', message: err?.message ?? String(err) });
    }
  }, [api, refreshAll, zh]);

  const demoAnnotations = useCallback(async () => {
    try {
      await api?.skydiveAnnotate?.({
        skin: cfg.overlaySkin,
        ttlMs: 4500,
        ghostTarget: { x: Math.round(window.innerWidth * 0.68), y: 210, label: zh ? '预瞄准星演示' : 'Ghost Preview' },
        annotations: [
          { kind: 'callout', x: 180, y: 120, text: zh ? 'Skydive 7-Primitive 视觉标注层已就绪' : 'Skydive 7-Primitive Overlay Ready', tone: 'success' },
          { kind: 'arrow', fromX: 260, fromY: 168, toX: Math.round(window.innerWidth * 0.52), toY: 220, label: zh ? '指引箭头' : 'Guide arrow' },
        ],
      });
      dispatchHint(zh ? '已在桌面叠加层演示视觉标注（4.5 秒后自动淡出）' : 'Visual overlay annotations displayed (auto-fades in 4.5s)', 'info');
    } catch (err: any) {
      dispatchOpFailed({ op: zh ? '视觉标注演示' : 'Overlay demo', message: err?.message ?? String(err) });
    }
  }, [api, cfg.overlaySkin, zh]);

  return (
    <div className="br3">
      <PageTitle
        title={zh ? '语音操控 (Skydive)' : 'Voice Control (Skydive)'}
        subtitle={zh ? '全双工语音操控电脑 · 0ms 急停 · 物理鼠标瞬时接管 · 7 原语桌面视觉指引' : 'Full-duplex voice computer control · 0ms stop · instant mouse takeover · 7-primitive overlay'}
      />

      <Section>
        <SectionTitle title={zh ? '全局悬浮胶囊' : 'Global Floating Pill'} />
        <SettingsCard>
          <SettingsRow
            leading={<Glyph d={G_SHIELD} />}
            title={zh ? '系统桌面操控权限' : 'macOS Desktop Control Permissions'}
            desc={
              permState == null
                ? (zh ? '仅在操控其他桌面应用时需要，开机不会主动弹窗打扰' : 'Only needed for controlling desktop apps; never pops up on launch')
                : permState.usable && permState.screenRecording
                  ? (zh ? '辅助功能与屏幕录制均已就绪' : 'Accessibility and Screen Recording are ready')
                  : permState.degraded
                    ? (zh ? '辅助功能授权在更新后已失效，请点右侧「权限引导」修复' : 'Accessibility permission is stale after an update — open guide to fix')
                    : (zh
                        ? `辅助功能：${permState.usable ? '已开启' : '未开启'} · 屏幕录制：${permState.screenRecording ? '已开启' : '未开启'}`
                        : `Accessibility: ${permState.usable ? 'On' : 'Off'} · Screen Recording: ${permState.screenRecording ? 'On' : 'Off'}`)
            }
            control={
              <NeoxButton onClick={() => { void api?.computerUsePromptGuide?.({ source: 'settings' }); }}>
                {zh ? '权限引导' : 'Permission Guide'}
              </NeoxButton>
            }
          />
          <SettingsRow
            leading={<span className="nx-row-glyph" aria-hidden="true"><Icons.Skydive width={16} height={16} /></span>}
            title={zh ? 'Skydive 置顶悬浮指挥条' : 'Skydive Always-on-Top Command Pill'}
            desc={
              zh
                ? `当前状态：${active ? `运行中 (${phase})` : '待机'} · 全局热键 ⌘⇧K · 自动对截屏隐身且不隐藏 Dock`
                : `Status: ${active ? `Active (${phase})` : 'Idle'} · Shortcut ⌘⇧K · Invisible to screenshots`
            }
            control={
              <div style={{ display: 'flex', gap: 8 }}>
                <NeoxButton onClick={() => { void demoAnnotations(); }}>
                  {zh ? '演示标注层' : 'Test Overlay'}
                </NeoxButton>
                <NeoxButton variant="primary" onClick={() => { void launchPill(); }}>
                  {active ? (zh ? '关闭悬浮条' : 'Stop Pill') : (zh ? '启动悬浮条' : 'Launch Pill')}
                </NeoxButton>
              </div>
            }
          />
          <SettingsRow
            leading={<Glyph d={G_SPARK} />}
            title={zh ? '默认操控模式' : 'Default Mode'}
            desc={zh ? '操控：直接代点；指引：只画聚光灯和箭头不误点；问答：仅看屏回答' : 'Control: act on UI · Guide: draw annotations only · Ask: visual Q&A'}
            control={
              <Segmented
                value={cfg.mode}
                onChange={(v) => { void patchConfig({ mode: v as SkydiveMode }); }}
                options={[
                  { value: 'control', label: zh ? '操控' : 'Control' },
                  { value: 'guide', label: zh ? '指引' : 'Guide' },
                  { value: 'ask', label: zh ? '问答' : 'Ask' },
                ]}
              />
            }
          />
          <SettingsRow
            leading={<Glyph d={G_BOLT} />}
            title={zh ? '执行速度档位' : 'Execution Speed'}
            desc={zh ? '极速档优先本地直达指令与快拍，稳健档逐步二次核验' : 'Fastest favors direct local commands; Careful verifies every mutation'}
            control={
              <Segmented
                value={cfg.speedTier}
                onChange={(v) => { void patchConfig({ speedTier: v as SpeedTier }); }}
                options={[
                  { value: 'fastest', label: zh ? '极速' : 'Fastest' },
                  { value: 'default', label: zh ? '均衡' : 'Balanced' },
                  { value: 'careful', label: zh ? '稳健' : 'Careful' },
                ]}
              />
            }
          />
          <SettingsRow
            leading={<Glyph d={G_SPEAK} />}
            title={zh ? '语音反馈与叠加层风格' : 'Voice Narration & Overlay Skin'}
            desc={zh ? '支持全双工随时插话打断播报；极光流光细边取代重度蓝罩' : 'Supports full-duplex barge-in; Aurora edge glow replaces heavy blue tint'}
            control={
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Segmented
                  value={cfg.narration}
                  onChange={(v) => { void patchConfig({ narration: v as NarrationStyle }); }}
                  options={[
                    { value: 'concise', label: zh ? '简洁' : 'Concise' },
                    { value: 'guided', label: zh ? '详细' : 'Guided' },
                    { value: 'silent', label: zh ? '静音' : 'Silent' },
                  ]}
                />
                <Segmented
                  value={cfg.overlaySkin}
                  onChange={(v) => { void patchConfig({ overlaySkin: v as OverlaySkin }); }}
                  options={[
                    { value: 'aurora', label: zh ? '极光边' : 'Aurora' },
                    { value: 'classic', label: zh ? '经典罩' : 'Classic' },
                  ]}
                />
              </div>
            }
          />
        </SettingsCard>
      </Section>

      <Section>
        <SectionTitle title={zh ? '隐私遮蔽与瞬时接管' : 'Privacy Mask & Instant Takeover'} />
        <SettingsCard>
          <SwitchRow
            leading={<Glyph d={G_SHIELD} />}
            title={zh ? '敏感窗口自动隐私遮蔽' : 'Auto Privacy Mask on Sensitive Windows'}
            desc={zh ? '切到 1Password、Bitwarden、钥匙串、密码与网银支付页时自动暂停截帧并脱敏' : 'Automatically redacts screen capture on 1Password, Bitwarden, Keychain, and banking windows'}
            checked={cfg.privacyMaskEnabled}
            onChange={(v) => { void patchConfig({ privacyMaskEnabled: v }); }}
          />
          <SettingsRow
            leading={<Glyph d={G_MOUSE} />}
            title={zh ? `物理鼠标瞬时接管阈值（${cfg.takeoverMoveThresholdPx} px）` : `Instant Mouse Takeover Threshold (${cfg.takeoverMoveThresholdPx} px)`}
            desc={zh ? 'AI 操作期间只要你挪动鼠标超过该距离，立即暂停并交还控制权' : 'Suspends AI control immediately whenever you physically move the mouse beyond this distance'}
            control={
              <input
                type="range"
                min={20}
                max={100}
                step={4}
                value={cfg.takeoverMoveThresholdPx}
                onChange={(e) => { void patchConfig({ takeoverMoveThresholdPx: Number(e.target.value) }); }}
                style={{ width: 140, accentColor: 'var(--clay-blue, #2f6bff)' }}
              />
            }
          />
          <div className="nx-row br-sites-row">
            <span className="nx-row__leading"><Glyph d={G_BLOCK} /></span>
            <div className="br-sites">
              <span className="br-sites__label">{zh ? '自定义隐私遮蔽应用' : 'Custom Privacy-Blocked Apps'}</span>
              {cfg.blockedApps.map((name) => (
                <span key={name} className="br-sites__chip">
                  {name}
                  <button
                    type="button"
                    aria-label={zh ? `移除 ${name}` : `Remove ${name}`}
                    onClick={() => removeBlockedApp(name)}
                  >
                    ×
                  </button>
                </span>
              ))}
              <input
                className="br-sites__input"
                value={draftApp}
                onChange={(e) => setDraftApp(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addBlockedApp();
                  }
                }}
                placeholder={zh ? '添加应用名或窗口标题关键词，回车确认' : 'Add app name or title keyword, press Enter'}
              />
            </div>
          </div>
        </SettingsCard>
        <p className="br-sites-note">
          {zh ? '内建已永久保护 1Password、Bitwarden、钥匙串访问及支付收银台；说出「停 / 别动 / 住手」可 0ms 急停。' : '1Password, Bitwarden, Keychain Access and payment screens are always protected; say "stop" or "hands off" for 0ms emergency halt.'}
        </p>
      </Section>

      <Section>
        <SectionTitle title={zh ? '近期声控审计轨迹' : 'Recent Skydive Audit Trail'} />
        <SettingsCard>
          {audit.length === 0 ? (
            <SettingsRow
              title={zh ? '暂无声控操作记录' : 'No Skydive audit entries yet'}
              desc={zh ? '呼出悬浮条并下达语音指令后，急停、接管、高风险确认与路由耗时将记录在此' : 'Emergency stops, mouse takeovers, confirmations, and dispatch timings appear here'}
              control={
                <NeoxButton onClick={() => { void refreshAll(); }}>{zh ? '刷新' : 'Refresh'}</NeoxButton>
              }
            />
          ) : (
            audit.map((item) => (
              <SettingsRow
                key={item.id}
                title={`${formatAuditKind(item.kind, zh)}${item.app ? ` · ${item.app}` : ''}`}
                desc={item.transcript ? `「${item.transcript}」 — ${item.detail}` : item.detail}
                control={
                  <span style={{ fontSize: 12, opacity: 0.65, fontVariantNumeric: 'tabular-nums' }}>
                    {typeof item.latencyMs === 'number' ? `${item.latencyMs}ms · ` : ''}
                    {new Date(item.ts).toLocaleTimeString()}
                  </span>
                }
              />
            ))
          )}
        </SettingsCard>
      </Section>
    </div>
  );
};

export default SkydiveTab;
