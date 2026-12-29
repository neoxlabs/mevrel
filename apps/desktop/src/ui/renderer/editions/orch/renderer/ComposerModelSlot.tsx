import React, { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { agentLogo } from './agentLogos';
import { bindingOf, listModels, setSessionModel, subscribeBindings, type OrchModel, type OrchModels } from './orchStore';
import type { OverlayComposerHost, OverlayComposerSlotProps } from '../../../modules/shell/modeRegistry';
import { useThinkLevels } from '../../../modules/agent-timeline/ThinkLevel';
import { shownLevel, thinkLabel } from '../../../modules/agent-timeline/thinkLevels';
import { ProviderBrandIcon, inferProviderBrand } from '../../../modules/agent-timeline/ProviderBrandIcon';
import { CodexModelMenu, Bolt, effortNameOf, prettyName } from '../../../modules/agent-timeline/CodexModelMenu';

const AGENT_NAME: Record<string, string> = { codex: 'Codex', claude_code: 'Claude Code', kimi: 'Kimi Code', grok: 'Grok', opencode: 'OpenCode' };

/* 菜单本体 (思考强度滑杆 / 选择模型) 12-01 抽到 modules/agent-timeline/CodexModelMenu.tsx, Code 的模型选择器共用 */
const effortName = effortNameOf;
const ModelMenu = CodexModelMenu;

/**
 * Neox 自己当主力 (neox-1): 同一个 Codex 式胶囊 + 菜单, 内容换成 Neox 的模型 (输入框经 host 交过来) 和 Neox 的思考档。
 * Orch 里没有 Director —— 谁干什么由用户自己在右卡安排, 所以这里只有模型和思考强度。
 */
const NeoxLeadSlot: React.FC<{ zh: boolean; host: OverlayComposerHost }> = ({ zh, host }) => {
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const cur = host.models.find((m) => m.id === host.selectedId) ?? host.models[0];
  const t = useThinkLevels(cur?.id ?? '');
  if (!cur) return null;
  const levels = t?.levels ?? [];
  const effort = levels.length ? shownLevel(host.effortOf(cur.id), levels, t!.fallback) : undefined;
  const labelOf = (e: string) => thinkLabel(e, levels, zh);
  const brandOf = (m: { id: string; name: string; providerId?: string }) => inferProviderBrand({ id: m.id, name: m.name, providerId: m.providerId });
  const icon = (id: string) => {
    const m = host.models.find((x) => x.id === id);
    const brand = m ? brandOf(m) : 'generic';
    return brand !== 'generic' ? <ProviderBrandIcon brand={brand} size={14} /> : null;
  };
  const data: OrchModels = { models: host.models.map((m) => ({ id: m.id, name: m.name, efforts: [] })) };
  return (
    <div className="atl-model" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`atl-composer__model orch-model-chip${menu ? ' is-open' : ''}`}
        title={zh ? '模型与思考强度' : 'Model and reasoning'}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(e) => setMenu(menu ? null : e.currentTarget.getBoundingClientRect())}
      >
        {icon(cur.id) && <span className="atl-composer__model__brand" aria-hidden="true">{icon(cur.id)}</span>}
        <span className="atl-composer__model__label" title={cur.name}>{cur.name}</span>
        {effort && levels.length > 1 && <span className="orch-model-chip__effort">{labelOf(effort)}</span>}
        <span className="atl-composer__model__caret" aria-hidden="true">
          <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="m3 4.5 3 3 3-3" /></svg>
        </span>
      </button>
      {menu && (
        <ModelMenu
          anchor={menu}
          zh={zh}
          data={data}
          model={{ id: cur.id, name: cur.name, efforts: levels }}
          modelName={cur.name}
          currentModel={cur.id}
          effort={effort}
          fastOn={false}
          labelOf={labelOf}
          iconOf={icon}
          primaryCount={Infinity}
          onEffort={(lv) => host.setEffort(cur.id, lv)}
          onFast={() => {}}
          onModel={(id) => { setMenu(null); host.select(id); }}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
};

/** stamp=false: 进程视图里的输入框用 —— 不往上找卡片打 logo 标 (会一路找到主卡, 把主会话的头像换掉) */
export const OrchComposerModelSlot: React.FC<OverlayComposerSlotProps & { stamp?: boolean }> = ({ sessionId, zh, stamp = true, host }) => {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeBindings(bump), []);
  const b = bindingOf(sessionId);
  if (b?.agent === 'neox' && host) return <NeoxLeadSlot zh={zh} host={host} />;
  return <AgentSlot sessionId={sessionId} zh={zh} stamp={stamp} />;
};

const AgentSlot: React.FC<{ sessionId: string; zh: boolean; stamp: boolean }> = ({ sessionId, zh, stamp }) => {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeBindings(bump), []);
  const b = bindingOf(sessionId);
  const [data, setData] = useState<OrchModels | null>(null);
  const [menu, setMenu] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!b?.agent) return;
    let alive = true;
    void listModels(b.agent).then((r) => { if (alive) setData(r); });
    return () => { alive = false; };
  }, [b?.agent]);

  /* 头像换成这家的 logo: 给装着这只输入框的那张卡 (往上找到含 .atl-feed / 空态的祖先) 打 data-orch-agent,
   * orch.css 按它把折叠行 / 正在跑的那枚 Neox 标换掉。不改共享组件; 胶囊卸载 (切回 Neox 会话) 就摘掉。
   * 每次渲染都重找: 空会话 → 发出第一句 (出现 .atl-feed) 时, 装输入框的那张卡会换 */
  const hostRef = useRef<HTMLDivElement>(null);
  const logo = b ? agentLogo(b.agent) : undefined;
  useLayoutEffect(() => {
    if (!stamp) return;
    let el: HTMLElement | null = hostRef.current;
    while (el && !el.querySelector('.atl-feed, .atl-empty-stage__top')) el = el.parentElement;
    if (!el || !b?.agent) return;
    el.setAttribute('data-orch-agent', b.agent);
    if (logo) el.style.setProperty('--orch-agent-logo', `url("${logo}")`);
    const host = el;
    return () => { host.removeAttribute('data-orch-agent'); host.style.removeProperty('--orch-agent-logo'); };
  });

  if (!b) return null;
  const modelId = b.model ?? data?.defaultModel;
  const model = data?.models.find((m) => m.id === modelId);
  const modelName = model ? prettyName(model) : (modelId ?? AGENT_NAME[b.agent] ?? b.agent);
  const efforts = model?.efforts ?? [];
  const effort = b.effort ?? (b.model ? model?.defaultEffort : data?.defaultEffort) ?? model?.defaultEffort;
  const fastOn = !!model?.fastTier && (b.serviceTier ? b.serviceTier !== 'default' : !!data?.defaultFast);

  return (
    <div ref={hostRef} className="atl-model" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`atl-composer__model orch-model-chip${menu ? ' is-open' : ''}`}
        title={zh ? `${AGENT_NAME[b.agent] ?? b.agent} 的模型与推理强度` : `${AGENT_NAME[b.agent] ?? b.agent} model and reasoning`}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(e) => setMenu(menu ? null : e.currentTarget.getBoundingClientRect())}
      >
        {logo && <span className="atl-composer__model__brand" aria-hidden="true"><img className="orch-model-chip__logo" src={logo} alt="" draggable={false} /></span>}
        {fastOn && <Bolt className="orch-model-chip__bolt" />}
        <span className="atl-composer__model__label" title={modelName}>{modelName}</span>
        {effort && efforts.length > 0 && <span className="orch-model-chip__effort">{effortName(effort, zh)}</span>}
        <span className="atl-composer__model__caret" aria-hidden="true">
          <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="m3 4.5 3 3 3-3" /></svg>
        </span>
      </button>
      {menu && (
        <ModelMenu
          anchor={menu}
          zh={zh}
          data={data}
          model={model}
          modelName={modelName}
          currentModel={modelId}
          effort={effort}
          fastOn={fastOn}
          onEffort={(lv) => { void setSessionModel(sessionId, { effort: lv }); }}
          onFast={(on) => { void setSessionModel(sessionId, { serviceTier: on ? model?.fastTier?.id ?? 'priority' : 'default' }); }}
          onModel={(id) => { setMenu(null); void setSessionModel(sessionId, { model: id, effort: null }); }}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
};

