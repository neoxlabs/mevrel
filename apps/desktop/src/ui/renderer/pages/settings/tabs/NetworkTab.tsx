import React from 'react';
import { useI18n } from '../../../hooks/useI18n';
import Icons from '../../../components/Icons';
import { PageTitle, Section, SectionTitle, SettingsCard, SettingsRow, Switch } from '../../../components/settings-base';
import { SettingTip } from '../SettingTip';
import { dispatchOpFailedFromError } from '../../../components/notifyEvents';
import './NetworkTab.clay.css';
import { NetRequestLog } from './NetRequestLog';

type Copy = { zh: string; en: string };
type Status = 'on' | 'on-demand' | 'off' | 'master-off' | 'unavailable';
interface CategoryView {
  id: string;
  label: Copy;
  when: Copy;
  data: Copy;
  hosts: string[];
  optional: boolean;
  available: boolean;
  defaultOn: boolean;
  offEffect?: Copy;
  status: Status;
  allowed: boolean;
}
interface ActivityRecord { at: number; lastAt: number; category: string; host: string; count: number }
interface Snapshot { optionalOff: boolean; categories: CategoryView[]; recent: ActivityRecord[] }

const ICONS: Record<string, React.FC> = {
  account: Icons.User,
  'model-provider': Icons.Key,
  'external-agent': Icons.Terminal,
  'agent-tools': Icons.Search,
  'plugin-store': Icons.Puzzle,
  'update-check': Icons.Download,
  'crash-reports': Icons.AlertTriangle,
  'edge-probe': Icons.Activity,
  relay: Icons.Wifi,
};

const HOUR = 60 * 60_000;
const BUCKETS = 12; /* 一小时 12 格, 每格 5 分钟 */

/** 一类连接最近一小时的次数, 按 5 分钟分桶 (记录是合并过的: count 记在 lastAt 那一格) */
function bucketsFor(records: ActivityRecord[], category: string, now: number): number[] {
  const out = new Array<number>(BUCKETS).fill(0);
  for (const r of records) {
    if (r.category !== category) continue;
    const age = now - r.lastAt;
    if (age < 0 || age >= HOUR) continue;
    const idx = BUCKETS - 1 - Math.floor(age / (HOUR / BUCKETS));
    out[idx] += r.count;
  }
  return out;
}

const Spark: React.FC<{ values: number[]; label: string }> = ({ values, label }) => {
  const max = Math.max(1, ...values);
  const w = 4;
  const gap = 2;
  const h = 18;
  return (
    <svg className="nw3-spark" width={values.length * (w + gap) - gap} height={h} role="img" aria-label={label}>
      {values.map((v, i) => {
        const bh = v === 0 ? 2 : Math.max(3, Math.round((v / max) * h));
        return <rect key={i} x={i * (w + gap)} y={h - bh} width={w} height={bh} rx={1} className={v ? 'is-hit' : ''} />;
      })}
    </svg>
  );
};

export default function NetworkTab(): React.ReactElement {
  const { isZh } = useI18n();
  const L = (c?: Copy) => (c ? (isZh ? c.zh : c.en) : '');
  const [snap, setSnap] = React.useState<Snapshot | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [now, setNow] = React.useState(() => Date.now());

  const load = React.useCallback(() => {
    Promise.resolve((window as any).neox?.getNetworkActivity?.())
      .then((s: Snapshot | undefined) => {
        if (s) { setSnap(s); setFailed(false); } else setFailed(true);
        setNow(Date.now());
      })
      .catch(() => setFailed(true));
  }, []);

  React.useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const save = async (patch: { optionalOff: boolean } | { category: string; allowed: boolean }) => {
    try {
      const next = await (window as any).neox?.setNetworkActivityPrefs?.(patch);
      if (next) setSnap(next);
    } catch (e) {
      dispatchOpFailedFromError(isZh ? '保存网络设置' : 'Save network setting', e);
      load();
    }
  };

  const labelOf = (id: string) => L(snap?.categories.find((c) => c.id === id)?.label) || id;
  const fmtTime = (t: number) => new Date(t).toLocaleTimeString(isZh ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const tip = (c: CategoryView) => (
    <SettingTip>
      <span className="nw3-tip">
        <b>{isZh ? '什么时候' : 'When'}</b><span>{L(c.when)}</span>
        <b>{isZh ? '发什么' : 'Sends'}</b><span>{L(c.data)}</span>
        {c.offEffect && <><b>{isZh ? '关掉后' : 'If off'}</b><span>{L(c.offEffect)}</span></>}
      </span>
    </SettingTip>
  );

  const row = (c: CategoryView) => {
    const Icon = ICONS[c.id] ?? Icons.Globe;
    const hosts = c.hosts.length > 0
      ? c.hosts
      : [...new Set((snap?.recent ?? []).filter((r) => r.category === c.id).map((r) => r.host))].slice(0, 3);
    const control = !c.available ? (
      <span className="nw3-tag">{isZh ? '此版本没有' : 'Not in this edition'}</span>
    ) : !c.optional ? (
      <span className="nw3-tag">{isZh ? '用时才连' : 'On use'}</span>
    ) : (
      <Switch
        checked={c.allowed}
        disabled={c.status === 'master-off'}
        onChange={(v: boolean) => void save({ category: c.id, allowed: v })}
        aria-label={L(c.label)}
      />
    );
    return (
      <SettingsRow
        key={c.id}
        className={`nw3-row${c.allowed ? '' : ' is-off'}`}
        leading={<span className="nw3-glyph" aria-hidden="true"><Icon /></span>}
        title={<span className="nw3-title">{L(c.label)}{tip(c)}</span>}
        desc={hosts.length > 0 ? (
          <span className="nw3-hosts">{hosts.map((h) => <code key={h}>{h}</code>)}</span>
        ) : undefined}
        control={(
          <span className="nw3-control">
            <Spark values={bucketsFor(snap?.recent ?? [], c.id, now)} label={isZh ? '最近一小时' : 'Last hour'} />
            {control}
          </span>
        )}
      />
    );
  };

  const background = snap?.categories.filter((c) => c.optional) ?? [];
  const onDemand = snap?.categories.filter((c) => !c.optional) ?? [];

  return (
    <div className="settings-panel-content nw3">
      <PageTitle title={isZh ? '网络活动' : 'Network activity'} />

      {failed && !snap ? (
        <p className="nw3-empty">{isZh ? '读不到网络活动。' : 'Could not read network activity.'}</p>
      ) : !snap ? (
        <p className="nw3-empty neox-text-shimmer">{isZh ? '读取中…' : 'Loading…'}</p>
      ) : (
        <>
          <Section>
            <SettingsCard>
              <SettingsRow
                className="nw3-row nw3-master"
                leading={<span className="nw3-glyph" aria-hidden="true"><Icons.Shield /></span>}
                title={(
                  <span className="nw3-title">
                    {isZh ? '关闭所有可选连接' : 'Turn off all optional connections'}
                    <SettingTip>
                      {isZh
                        ? '关掉下面「后台连接」里的全部项目。你自己发消息、登录、打开插件页时的连接不受影响。'
                        : 'Turns off everything under Background. Connections you start yourself (sending, signing in, opening Plugins) are unaffected.'}
                    </SettingTip>
                  </span>
                )}
                control={(
                  <Switch
                    checked={snap.optionalOff}
                    onChange={(v: boolean) => void save({ optionalOff: v })}
                    aria-label={isZh ? '关闭所有可选连接' : 'Turn off all optional connections'}
                  />
                )}
              />
            </SettingsCard>
          </Section>

          <Section>
            <SectionTitle title={isZh ? '后台连接' : 'Background'} />
            <SettingsCard>{background.map(row)}</SettingsCard>
          </Section>

          <Section>
            <SectionTitle title={isZh ? '你操作时才连' : 'Only when you act'} />
            <SettingsCard>{onDemand.map(row)}</SettingsCard>
          </Section>

          <Section>
            <SectionTitle title={isZh ? '请求日志 · 24 小时' : 'Request log · 24h'} />
            <SettingsCard><NetRequestLog isZh={isZh} /></SettingsCard>
          </Section>

          <Section>
            <SectionTitle title={isZh ? '最近连接' : 'Recent connections'} />
            <SettingsCard>
              {snap.recent.length === 0 ? (
                <p className="nw3-empty">{isZh ? '本次启动后还没有对外连接。' : 'No connections since launch.'}</p>
              ) : (
                <ul className="nw3-log">
                  {snap.recent.slice(0, 50).map((r, i) => (
                    <li key={`${r.at}-${r.category}-${r.host}-${i}`} className="nw3-log__row">
                      <span className="nw3-log__time">{fmtTime(r.lastAt)}</span>
                      <span className="nw3-log__cat">{labelOf(r.category)}</span>
                      <code className="nw3-log__host">{r.host}</code>
                      <span className="nw3-log__count">{r.count > 1 ? `×${r.count}` : ''}</span>
                    </li>
                  ))}
                </ul>
              )}
            </SettingsCard>
          </Section>
        </>
      )}
    </div>
  );
}
