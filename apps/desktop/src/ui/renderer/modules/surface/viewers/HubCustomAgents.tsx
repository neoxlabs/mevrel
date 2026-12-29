/**
 * Agent Hub 列表底部「自定义」(V-03): 用户自己加的命令行 Agent。
 *   收起时一行「+ 加一个命令行 Agent」; 展开四个字段 (名字 · 命令 · 参数 · 输出格式), 存好立刻能派。
 *   参数里要有 {{prompt}} (ACP 相反: 不放), 写错了逐条说哪里不对 (跟插件清单同一套校验)。
 */

import React from 'react';
import { NxSelect } from '../../../components/NxSelect';

type Custom = { id: string; name: string; command: string; args: string[]; format: string };
type Api = { agentHubCustom?: (req: { action?: 'add' | 'remove'; id?: string; agent?: { name: string; command: string; args: string; format: string } }) => Promise<{ ok: boolean; errors?: string[]; agents: Custom[] }> };
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

const FORMATS: Array<[string, string]> = [
  ['text', '纯文本'], ['claude-stream-json', 'Claude stream-json'], ['codex-json', 'Codex --json'], ['opencode-json', 'OpenCode json'],
  ['kimi-stream-json', 'Kimi stream-json'], ['pi-json', 'Pi json'], ['agy-stream-json', 'agy stream-json'], ['zcode-stream-json', 'ZCode stream-json'],['droid-stream-json', 'Droid stream-json'], ['cline-json', 'Cline --json'],
  ['acp', 'ACP'],
];
/* ACP (V-02): 任务书走协议, 参数只放进 ACP 模式的开关 (可以空着) */
const DEFAULT_ARGS = '-p {{prompt}}';
const argsFor = (format: string, args: string) => (format === 'acp' && args === DEFAULT_ARGS ? '' : format !== 'acp' && !args.trim() ? DEFAULT_ARGS : args);

export const HubCustomAgents: React.FC<{ isZh: boolean }> = ({ isZh }) => {
  const [list, setList] = React.useState<Custom[] | null>(null);
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState({ name: '', command: '', args: DEFAULT_ARGS, format: 'text' });
  const [errors, setErrors] = React.useState<string[]>([]);

  const call = React.useCallback(async (req: Parameters<NonNullable<Api['agentHubCustom']>>[0] = {}) => {
    const r = await api().agentHubCustom?.(req);
    if (!r) return false;
    setList(r.agents);
    setErrors(r.ok ? [] : r.errors ?? []);
    return r.ok;
  }, []);
  React.useEffect(() => { void call(); }, [call]);

  if (!api().agentHubCustom || !list) return null;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const setFormat = (format: string) => { setForm((f) => ({ ...f, format, args: argsFor(format, f.args) })); };
  const acp = form.format === 'acp';

  return (
    <div className="nx-hub-custom">
      {list.map((c) => (
        <div key={c.id} className="nx-hub-row nx-hub-custom-row" aria-disabled="true">
          <i className="nx-hub-custom-mark" aria-hidden>{c.name.slice(0, 1).toUpperCase()}</i>
          <div className="nx-hub-who"><b>{c.name}</b><span title={`${c.command} ${c.args.join(' ')}`}>{c.command} {c.args.join(' ')}</span></div>
          <button type="button" className="nx-hub-ic" aria-label={isZh ? '删除' : 'Remove'} onClick={() => void call({ action: 'remove', id: c.id })}>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><path d="M3 3l6 6M9 3l-6 6" /></svg>
          </button>
        </div>
      ))}
      {!open ? (
        <button type="button" className="nx-hub-custom-add" onClick={() => setOpen(true)}>+ {isZh ? '添加命令行 Agent' : 'Add command-line agent'}</button>
      ) : (
        <form
          className="nx-hub-custom-form"
          onSubmit={(e) => { e.preventDefault(); void call({ action: 'add', agent: form }).then((ok) => { if (ok) { setOpen(false); setForm({ name: '', command: '', args: DEFAULT_ARGS, format: 'text' }); } }); }}
        >
          <input placeholder={isZh ? '名字' : 'Name'} value={form.name} onChange={set('name')} autoFocus />
          <input placeholder={isZh ? '命令 (如 cursor-agent)' : 'Command (e.g. cursor-agent)'} value={form.command} onChange={set('command')} spellCheck={false} />
          <input className="is-wide" placeholder={acp ? '--experimental-acp' : DEFAULT_ARGS} value={form.args} onChange={set('args')} spellCheck={false} title={acp ? (isZh ? '进 ACP 模式的参数, 可空' : 'Flags that start ACP mode; may be empty') : isZh ? '{{prompt}} = 任务书; 可选 {{model}} {{workdir}}' : '{{prompt}} = the task; optional {{model}} {{workdir}}'} />
          <NxSelect size="sm" value={form.format} onChange={setFormat} options={FORMATS.map(([value, label]) => ({ value, label }))} />
          {errors.length > 0 && <div className="nx-hub-err-inline is-wide">{errors[0]}</div>}
          <div className="nx-hub-custom-act is-wide">
            <button type="button" className="nx-hub-btn" onClick={() => { setOpen(false); setErrors([]); }}>{isZh ? '算了' : 'Cancel'}</button>
            <button type="submit" className="nx-hub-btn is-pri">{isZh ? '加上' : 'Add'}</button>
          </div>
        </form>
      )}
    </div>
  );
};

export default HubCustomAgents;
