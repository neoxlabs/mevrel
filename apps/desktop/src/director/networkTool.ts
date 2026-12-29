/**
 * director_network —— 对话里管常用网络 (D-03): 「这是我的网络」「我有哪些常用网络」「删掉那个」「关掉网络检查」
 *
 *   记住 / 删 / 开关会影响订阅账号的风控保护, 要用户点头 (ASK); 只看不用问。
 */

import type { Tool } from '@mevrel/kernel/types/index.js';
import { ToolCategory, ToolPermission } from '@mevrel/kernel/types/permissions.js';
import { checkNetworkGate, listTrustedNetworks, removeTrustedNetwork, setNetworkGateEnabled, trustCurrentNetwork } from './networkGate.js';

export const NETWORK_TOOL_NAME = 'director_network';

type Args = { action?: 'status' | 'trust_current' | 'remove' | 'enable' | 'disable'; id?: string };

export async function runNetworkTool(args: Args): Promise<string> {
  const action = args?.action ?? 'status';
  try {
    if (action === 'trust_current') {
      const n = await trustCurrentNetwork();
      return `记住了: ${n.label} 以后算常用网络, 派活不再拦。`;
    }
    if (action === 'remove') {
      if (!args.id) return '要删哪一个? 先用 action="status" 看 id。';
      removeTrustedNetwork(args.id);
      return '删掉了。下次在那个网络派活会先问一次。';
    }
    if (action === 'enable' || action === 'disable') {
      setNetworkGateEnabled(action === 'enable');
      return action === 'enable' ? '常用网络检查已打开。' : '常用网络检查已关掉: 换网络也不会再提醒, 订阅账号被风控的风险自己担。';
    }
    const { enabled, trusted } = listTrustedNetworks();
    const now = await checkNetworkGate('account').catch(() => null);
    return JSON.stringify({
      enabled,
      current: now ? (now.verdict === 'allow' ? `放行 (${now.reason})` : `不在常用网络: ${now.current.label}`) : '读不到当前网络',
      trusted: trusted.map((t) => ({ id: t.id, label: t.label, addedAt: new Date(t.addedAt).toISOString(), lastSeenAt: new Date(t.lastSeenAt).toISOString() })),
    });
  } catch (err: any) {
    return `没办成: ${err?.message ?? err}`;
  }
}

export function createNetworkTool(): Tool {
  return {
    name: NETWORK_TOOL_NAME,
    description:
      'Manage the trusted-network check that protects the user\'s coding-agent subscriptions (Codex / Claude Code / Antigravity): before dispatching to a subscription account, '
      + 'Mevrel checks the machine is on one of the user\'s usual networks, because platforms flag accounts whose egress keeps changing. Only salted hashes are stored locally. '
      + 'Use when a dispatch was blocked with "不是平时那个网络" and the user confirms "这是我的网络" (trust_current), or the user asks to list / remove trusted networks or turn the check on/off.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'trust_current', 'remove', 'enable', 'disable'], description: 'status = list trusted networks and whether the current one passes.' },
        id: { type: 'string', description: 'For remove: the network id from status.' },
      },
      additionalProperties: false,
    },
    group: 'agent',
    isReadOnly: false,
    parallelSafety: 'unsafe',
    resultType: 'contextual',
    timeoutMs: 15_000,
    permission: {
      category: ToolCategory.SYSTEM,
      defaultPermission: ToolPermission.ASK,
      permissionReason: '改常用网络名单 (影响订阅账号的风控保护)',
      allowInAskMode: false,
    },
    function: (args: Args) => runNetworkTool(args),
  };
}
