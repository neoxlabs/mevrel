import React from 'react';
import type { CatalogViewState } from '../utils/modelProfileCatalogState';

type Props = { state: CatalogViewState; zh: boolean; retry: () => void };
export function ModelProfileCatalogNotice({ state, zh, retry }: Props) {
  const copy: Record<CatalogViewState, [string, string]> = {
    loading: [zh ? '正在读取模型…' : 'Loading models…', ''],
    ready: [zh ? '暂无可调整的聊天模型' : 'No chat models to tune yet',
      zh ? '启用聊天模型后，点「重新读取」。' : 'Enable a chat model, then refresh this list.'],
    'membership-error': [zh ? '未能刷新订阅模型' : 'Could not refresh subscription models',
      zh ? '请检查网络连接后重试。' : 'Check your connection and try again.'],
    'desktop-unavailable': [zh ? '桌面客户端的模型服务不可用' : 'The desktop model service is unavailable',
      zh ? '请完全退出并重开桌面客户端；若仍不可用，请更新客户端。' : 'Quit and reopen the desktop app. If the service is still unavailable, update the app.'],
    'read-error': [zh ? '未能读取本地模型配置' : 'Could not read the local model configuration',
      zh ? '请重新读取；若仍失败，请重启桌面客户端。' : 'Try again. If it still fails, restart the desktop app.'],
    'cloud-not-applied': [zh ? '桌面客户端未载入已获取的订阅模型' : 'The desktop app did not load the available subscription models',
      zh ? '请重启桌面客户端；若仍未显示，请更新客户端。' : 'Restart the desktop app. If the models are still missing, update the app.'],
  };
  const [title, hint] = copy[state];
  return <div className="remote-empty-clients" style={{ padding: '32px 0' }}>
    <span role="status">{title}</span>
    {hint && <span>{hint}</span>}
    {state !== 'loading' && <button type="button" className="btn-secondary" onClick={retry}>{zh ? '重新读取' : 'Refresh'}</button>}
  </div>;
}
