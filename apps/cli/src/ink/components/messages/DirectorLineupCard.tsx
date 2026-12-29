/**
 * director_lineup 的时间线卡 (K-04): 一步一行「角色 · 谁 · 一句理由」, 角色列按显示宽度对齐。
 *
 *   ● 阵容(中等 · 给登录页加验证码)
 *     ⎿ 计划  Codex        额度多, 擅长拆任务
 *       实现  Claude Code  · 指定
 *       审查  Antigravity  换一家审
 *
 *   pin / clear 回的是一句话: 标题「改阵容」, 那句话挂 ⎿ 下面。
 */
import React from 'react';
import { Text } from '../../../../vendor/ink/src/index.js';
import { NeoxTheme } from '../../theme.js';
import { Step, StepResult, ToolTitle } from './step.js';
import { getDisplayWidth, getLanguage } from '../../../i18n/index.js';
import { lineupView, parseLineupCard, type LineupRow } from '../../utils/directorLineup.js';

const isZh = (): boolean => { try { return getLanguage() === 'zh'; } catch { return false; } };
const pad = (s: string, w: number) => s + ' '.repeat(Math.max(0, w - getDisplayWidth(s)));

function actionOf(details?: string): string {
  const m = /"action"\s*:\s*"(\w+)"/.exec(details ?? '');
  return m ? m[1]! : 'propose';
}

const MARK: Record<NonNullable<LineupRow['mark']>, [string, string]> = {
  pinned: ['指定', 'pinned'], changed: ['换了人', 'changed'], added: ['新加', 'new'],
};

export const DirectorLineupCard: React.FC<{ message: string; details?: string; isStreaming?: boolean; sourceLabel?: string }> = ({
  message, details, isStreaming, sourceLabel,
}) => {
  const zh = isZh();
  const T = NeoxTheme;
  const src = sourceLabel ? <Text color={T.text.dim}>{`  ${sourceLabel}`}</Text> : null;
  const card = isStreaming ? null : parseLineupCard(details) ?? parseLineupCard(message);
  if (!card) {
    const action = actionOf(details);
    const verb = action === 'pin' ? (zh ? '改阵容' : 'Change lineup')
      : action === 'clear' ? (zh ? '忘掉记住的阵容' : 'Forget lineup')
        : (zh ? '排阵容' : 'Lineup');
    const said = isStreaming ? '' : message.trim();
    return (
      <Step tone={isStreaming ? 'running' : 'success'} title={<ToolTitle verb={verb} suffix={src} />}>
        {said && said !== 'director_lineup' ? <StepResult lines={[said]} /> : null}
      </Step>
    );
  }
  const view = lineupView(card, zh);
  const roleW = Math.max(0, ...view.rows.map((r) => getDisplayWidth(r.role)));
  const agentW = Math.max(0, ...view.rows.map((r) => getDisplayWidth(r.agent)));
  const task = view.task.length > 40 ? `${view.task.slice(0, 39)}…` : view.task;
  const target = [view.size, task].filter(Boolean).join(' · ');
  const rev = view.revision && view.revision > 1 ? <Text color={T.text.dim}>{zh ? `  第 ${view.revision} 版` : `  v${view.revision}`}</Text> : null;
  const lines = view.rows.map((r, i) => (
    <Text key={i} wrap="truncate-end">
      <Text color={r.muted ? T.text.faint : T.text.secondary}>{pad(r.role, roleW)}  </Text>
      <Text color={r.muted ? T.text.faint : r.mark ? T.brand.blue : T.text.primary} bold={!r.muted}>{pad(r.agent, agentW)}</Text>
      {r.mark ? <Text color={T.brand.blue}>{`  · ${MARK[r.mark][zh ? 0 : 1]}`}</Text> : null}
      {r.why ? <Text color={r.muted ? T.text.faint : T.text.dim}>{`  ${r.why}`}</Text> : null}
    </Text>
  ));
  return (
    <Step tone="success" title={<ToolTitle verb={zh ? '阵容' : 'Lineup'} target={target} suffix={<>{rev}{src}</>} />}>
      <StepResult lines={lines} />
    </Step>
  );
};
