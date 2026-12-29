import React, { useEffect, useState } from 'react';
import { useI18n } from '../../../hooks/useI18n';
import { useSettingsContext } from '../SettingsContext';
import { useNotifyConfig } from '../../../state/notifyStore';
import Icons from '../../../components/Icons';
import { CustomSelect } from '../../../components/CustomSelect';
import { PageTitle, NeoxButton, Section, SectionTitle, SettingsCard, SettingsRow, SwitchRow } from '../../../components/settings-base';
import { featureIntrosEnabled, resetFeatureIntros, setFeatureIntrosEnabled } from '../../../components/featureIntro/FeatureIntro';
import './NotifyTab.clay.css';

/* 行首图标: 稿里的线条图标, 现成图标库没有的三个在这里画 (1.5 线宽由 NotifyTab.clay.css 压) */
const Glyph: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="nt3-glyph" aria-hidden="true">{children}</span>
);

/* 免打扰时段: 原生 time 框的 12/24 小时制和时钟图标由 Chromium 自己定, 页面改不动 ——
 * 换成时 / 分两个下拉, 固定 24 小时制 */
const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h).padStart(2, '0'), label: String(h).padStart(2, '0') }));
const MINUTES = Array.from({ length: 60 }, (_, m) => ({ value: String(m).padStart(2, '0'), label: String(m).padStart(2, '0') }));
const TimePicker: React.FC<{ value: string; label: string; zh: boolean; onChange: (v: string) => void }> = ({ value, label, zh, onChange }) => {
  const [h = '00', m = '00'] = value.split(':');
  return (
    <span className="nt-time" role="group" aria-label={label}>
      <CustomSelect value={h} aria-label={zh ? '时' : 'Hour'} searchable={false}
        options={HOURS} onChange={(v) => onChange(`${v}:${m}`)} />
      <span className="nt-time__colon">:</span>
      <CustomSelect value={m} aria-label={zh ? '分' : 'Minute'} searchable={false}
        options={MINUTES} onChange={(v) => onChange(`${h}:${v}`)} />
    </span>
  );
};
const CheckCircleIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" /><path d="m8.5 12.5 2.3 2.3 4.7-5" />
  </svg>
);
const MusicIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" />
  </svg>
);
const WindowIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="16" rx="3" /><path d="M3 9h18" />
  </svg>
);

const NotifyTab: React.FC = () => {
  const { language } = useI18n();
  const zh = language === 'zh';
  const [notifyConfig, updateNotifyConfig] = useNotifyConfig();
  const { agentRuntime, setAgentRuntime } = useSettingsContext();
  const [backgroundSave, setBackgroundSave] = useState<'idle' | 'saving' | 'failed'>('idle');
  const saveBackgroundNotifications = async (enabled: boolean) => {
    if (!agentRuntime || backgroundSave === 'saving') return;
    setBackgroundSave('saving');
    try {
      const api = window.neox as { setAgentRuntimeConfig?: (p: { osNotifications: { enabled: boolean } }) => Promise<void> } | undefined;
      if (!api?.setAgentRuntimeConfig) throw new Error('Notification settings unavailable');
      await api.setAgentRuntimeConfig({ osNotifications: { enabled } });
      setAgentRuntime((prev: typeof agentRuntime) => prev && ({
        ...prev, osNotifications: { ...prev.osNotifications, enabled },
      }));
      setBackgroundSave('idle');
    } catch {
      setBackgroundSave('failed');
    }
  };

  const [availableSounds, setAvailableSounds] = useState<Array<{
    id: string;
    name: string;
    path?: string;
  }>>([{ id: 'none', name: 'None' }, { id: 'default', name: 'Default' }]);

  useEffect(() => {
    (async () => {
      try {
        const sounds = await window.neox.listAvailableSounds?.();
        if (sounds && sounds.length > 0) {
          setAvailableSounds(sounds);
        }
      } catch (error) {
        console.error('Failed to load available sounds:', error);
      }
    })();
  }, []);

  const [introsOn, setIntrosOn] = useState(featureIntrosEnabled);
  const [introsReset, setIntrosReset] = useState(false);

  const on = notifyConfig.enabled;
  const quiet = notifyConfig.quietHours;
  const setQuiet = (patch: Partial<typeof quiet>) => updateNotifyConfig({ ...notifyConfig, quietHours: { ...quiet, ...patch } });

  return (
    <div className="settings-panel-content nt3">
      <PageTitle
        title={zh ? '通知' : 'Notifications'}
        subtitle={zh ? '做完了叫你一声 · 只在你切到别的应用时才弹' : 'A heads-up when work is done · only when you are in another app'}
      />

      {/* UI 3.0: 总开关不再单独占页头, 放进「怎么提醒」第一行 */}
      <Section>
        <SectionTitle title={zh ? '怎么提醒' : 'How'} />
        <SettingsCard>
          <SwitchRow
            leading={<Glyph><CheckCircleIcon /></Glyph>}
            title={zh ? '任务完成时通知' : 'Notify when tasks finish'}
            checked={on}
            onChange={(v) => updateNotifyConfig({ ...notifyConfig, enabled: v })}
          />
          <SettingsRow
            leading={<Glyph><MusicIcon /></Glyph>}
            title={zh ? '提示音' : 'Sound'}
            desc={zh ? '完成时播放。' : 'Plays on completion.'}
            control={(
              <span className="nt-row">
                <span className="nt-row__grow">
                  <CustomSelect
                    className="nx-select-cs"
                    value={notifyConfig.sound}
                    disabled={!on}
                    onChange={(v) => updateNotifyConfig({ ...notifyConfig, sound: v })}
                    options={availableSounds.map(sound => ({
                      value: sound.id,
                      label: sound.id === 'none' ? (zh ? '无' : 'None')
                        : sound.id === 'default' ? (zh ? '默认' : 'Default')
                        : sound.name,
                    }))}
                  />
                </span>
                <NeoxButton
                  variant="ghost"
                  size="sm"
                  onClick={() => { if (notifyConfig.sound !== 'none') void window.neox.playSound?.(notifyConfig.sound); }}
                  disabled={!on || notifyConfig.sound === 'none'}
                  title={zh ? '试听' : 'Preview'}
                  aria-label={zh ? '试听' : 'Preview'}
                >
                  <Icons.Play />
                </NeoxButton>
              </span>
            )}
          />
          <SwitchRow
            advanced
            leading={<Glyph><WindowIcon /></Glyph>}
            title={zh ? '系统通知横幅' : 'System banner'}
            desc={zh ? '在系统通知中心显示。' : 'Shows in the notification center.'}
            checked={notifyConfig.systemNotification}
            disabled={!on}
            onChange={(v) => updateNotifyConfig({ ...notifyConfig, systemNotification: v })}
          />
          {agentRuntime && (
            <SwitchRow
              advanced
              leading={<Glyph><Icons.Cube /></Glyph>}
              title={zh ? '后台任务也通知' : 'Background work too'}
              desc={backgroundSave === 'failed'
                ? <span role="alert">{zh ? '未能保存，设置未更改。请重试。' : 'Could not save. Your setting is unchanged. Try again.'}</span>
                : backgroundSave === 'saving'
                  ? (zh ? '正在保存…' : 'Saving…')
                  : (zh ? '后台命令、子 Agent 跑完也推。' : 'Background commands and sub-agents.')}
              checked={agentRuntime.osNotifications.enabled}
              disabled={backgroundSave === 'saving'}
              onChange={(v) => void saveBackgroundNotifications(v)}
            />
          )}
        </SettingsCard>
      </Section>

      {/* 免打扰时段 — 影响完成通知与提醒到点弹窗 */}
      <Section>
        <SectionTitle title={zh ? '免打扰' : 'Quiet hours'} />
        <SettingsCard>
          <SwitchRow
            leading={<Glyph><Icons.Moon /></Glyph>}
            title={zh ? '免打扰时段' : 'Quiet hours'}
            desc={zh ? '时段内一律不弹，到点自动恢复。' : 'Nothing pops in this window.'}
            checked={quiet.enabled}
            onChange={(v) => setQuiet({ enabled: v })}
          />
          {quiet.enabled && (
            <SettingsRow
              leading={<Glyph><Icons.Clock /></Glyph>}
              title={zh ? '时段' : 'Window'}
              control={(
                <span className="nt-row">
                  <TimePicker value={quiet.start} label={zh ? '开始' : 'Start'} zh={zh}
                    onChange={(v) => setQuiet({ start: v })} />
                  <span className="nt-row__arrow">→</span>
                  <TimePicker value={quiet.end} label={zh ? '结束' : 'End'} zh={zh}
                    onChange={(v) => setQuiet({ end: v })} />
                </span>
              )}
            />
          )}
        </SettingsCard>
      </Section>

      <Section>
        <SectionTitle title={zh ? '新手引导' : 'Guidance'} />
        <SettingsCard>
          <SwitchRow
            leading={<Glyph><Icons.Lightbulb /></Glyph>}
            title={zh ? '功能介绍' : 'Feature tips'}
            desc={zh ? '第一次用某个功能时，弹一次怎么用。' : 'Show how to use a feature the first time you open it.'}
            checked={introsOn}
            onChange={(v) => { setFeatureIntrosEnabled(v); setIntrosOn(v); }}
          />
          <SettingsRow
            leading={<Glyph><Icons.Play /></Glyph>}
            title={zh ? '介绍再看一遍' : 'Show tips again'}
            desc={introsReset
              ? (zh ? '已重置，下次进各功能会再弹。' : 'Reset. Each feature shows its tip again.')
              : (zh ? '看过的全部重新弹。' : 'Show every tip again.')}
            control={
              <NeoxButton variant="ghost" size="sm" disabled={introsReset}
                onClick={() => { resetFeatureIntros(); setIntrosOn(true); setIntrosReset(true); }}>
                {zh ? '重置' : 'Reset'}
              </NeoxButton>
            }
          />
        </SettingsCard>
      </Section>
    </div>
  );
};

export default NotifyTab;
