/**
 * Orch 设置页 (设置 → 偏好 → Orch; 卡片右上齿轮也进这里)。只用共享的设置页积木, 跟其它设置页一个样子。
 *
 *   本机 Agent:  每家一行 —— logo · 名字 · 版本 / 没装
 *   新任务:      默认交给谁 (新建任务菜单里排第一, 回车直接选它)
 *   Codex:       服务商 (config.toml 里登记的那几个; 「跟随 Codex」= 不覆盖)
 *   权限:        外部 Agent 能动什么 —— 只读 / 工作区 / 完全
 */
import React, { useEffect, useState } from 'react';
import { PageTitle, Section, SectionTitle, SettingsCard, SettingsRow, Segmented, SwitchRow } from '../../../components/settings-base';
import { CustomSelect } from '../../../components/CustomSelect';
import { AGENT_NAME, agentLogo } from './agentLogos';
import { clearModelsCache, listAgents, orchApi, type OrchAgent } from './orchStore';

type Permission = 'readonly' | 'ask' | 'auto' | 'full';
interface Settings { defaultAgent: string; codexProvider?: string; permission: Permission; claudePermission?: Permission; fastMcp?: boolean }
interface SettingsReply { settings: Settings | null; codex: { providers: string[]; current: string | null } }

const api = () => orchApi() as ReturnType<typeof orchApi> & { orchSettings?: (patch?: Partial<Settings> | Record<string, unknown>) => Promise<SettingsReply> };

export const OrchSettingsPage: React.FC<{ zh: boolean }> = ({ zh }) => {
  const [data, setData] = useState<SettingsReply | null>(null);
  const [agents, setAgents] = useState<OrchAgent[]>([]);
  useEffect(() => {
    void api().orchSettings?.().then(setData).catch(() => {});
    void listAgents().then(setAgents);
  }, []);
  const s = data?.settings;
  const save = (patch: Record<string, unknown>) => {
    if ('codexProvider' in patch) clearModelsCache();
    void api().orchSettings?.(patch).then(setData).catch(() => {});
  };

  const installed = agents.filter((a) => a.installed);
  const providers = data?.codex.providers ?? [];
  const followLabel = zh
    ? `跟随 Codex${data?.codex.current ? ` · ${data.codex.current}` : ''}`
    : `Follow Codex${data?.codex.current ? ` · ${data.codex.current}` : ''}`;

  return (
    <div className="settings-panel-content orch-settings">
      <PageTitle title="Orch" />

      <Section>
        <SectionTitle title={zh ? '本机 Agent' : 'Agents on this computer'} />
        <SettingsCard>
          {agents.filter((a) => a.id !== 'neox').map((a) => (
            <SettingsRow
              key={a.id}
              leading={agentLogo(a.id) ? <img className="orch-settings__logo" src={agentLogo(a.id)} alt="" draggable={false} /> : undefined}
              title={AGENT_NAME[a.id] ?? a.name}
              control={(
                <span className={`orch-settings__ver${a.installed ? '' : ' is-missing'}`} title={a.path ?? undefined}>
                  {a.installed ? (a.version?.match(/\d+(?:\.\d+)+/)?.[0] || (zh ? '已安装' : 'Installed')) : (zh ? '未安装' : 'Not installed')}
                </span>
              )}
            />
          ))}
        </SettingsCard>
      </Section>

      <Section>
        <SectionTitle title={zh ? '新任务' : 'New tasks'} />
        <SettingsCard>
          <SettingsRow
            title={zh ? '默认交给' : 'Default agent'}
            control={(
              <Segmented
                aria-label={zh ? '默认交给' : 'Default agent'}
                value={s?.defaultAgent ?? 'codex'}
                onChange={(v) => save({ defaultAgent: v })}
                options={installed.map((a) => ({ value: a.id, label: AGENT_NAME[a.id] ?? a.name }))}
              />
            )}
          />
        </SettingsCard>
      </Section>

      <Section>
        <SectionTitle title="Codex" />
        <SettingsCard>
          <SettingsRow
            title={zh ? '服务商' : 'Provider'}
            control={(
              <CustomSelect
                className="nx-select-cs"
                aria-label={zh ? '服务商' : 'Provider'}
                value={s?.codexProvider ?? ''}
                options={[{ value: '', label: followLabel }, ...providers.map((p) => ({ value: p, label: p }))]}
                onChange={(v) => save({ codexProvider: v || null })}
              />
            )}
          />
          <SwitchRow
            title={zh ? '跳过启动慢的 MCP' : 'Skip slow MCP servers'}
            checked={!!s?.fastMcp}
            onChange={(v) => save({ fastMcp: v || null })}
          />
        </SettingsCard>
      </Section>

      <Section>
        <SectionTitle title={zh ? '权限' : 'Permissions'} />
        <SettingsCard>
          {/* 每家一档: 「每步都问」会弹 Mevrel 的审批卡; Claude Code 没有沙箱, 单独一档, 默认完全放开 */}
          {([['codex', 'permission', 'auto'], ['claude_code', 'claudePermission', 'full']] as const).map(([agent, key, def]) => (
            <SettingsRow
              key={agent}
              leading={agentLogo(agent) ? <img className="orch-settings__logo" src={agentLogo(agent)} alt="" draggable={false} /> : undefined}
              title={AGENT_NAME[agent]}
              control={(
                <Segmented
                  aria-label={`${AGENT_NAME[agent]} ${zh ? '权限' : 'permissions'}`}
                  value={(s?.[key] as Permission | undefined) ?? def}
                  onChange={(v) => save({ [key]: v })}
                  options={[
                    { value: 'readonly', label: zh ? '只读' : 'Read only' },
                    { value: 'ask', label: zh ? '每步都问' : 'Ask' },
                    { value: 'auto', label: zh ? '改工作区' : 'Workspace' },
                    { value: 'full', label: zh ? '完全访问' : 'Full access' },
                  ]}
                />
              )}
            />
          ))}
        </SettingsCard>
      </Section>
    </div>
  );
};
