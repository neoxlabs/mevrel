import { beforeEach, describe, expect, it } from 'vitest';
import {
  __resetNetworkActivity,
  buildNetworkCategories,
  hostOf,
  networkCategoryState,
  noteNetworkActivity,
  recentNetworkActivity,
  tapAxiosNetworkActivity,
  type NetworkCategoryId,
} from '../networkActivity.js';

const STANDARD = buildNetworkCategories({ officialServices: true, autoUpdate: true, releasesRepo: null });
const OPEN = buildNetworkCategories({ officialServices: false, autoUpdate: false, releasesRepo: 'neoxlabs/mevrel' });

const BACKGROUND: NetworkCategoryId[] = ['crash-reports', 'edge-probe', 'relay', 'update-check'];

describe('登记表', () => {
  it('两个发行版类别一样多, id 不重复', () => {
    expect(STANDARD.map((c) => c.id)).toEqual(OPEN.map((c) => c.id));
    expect(new Set(STANDARD.map((c) => c.id)).size).toBe(STANDARD.length);
  });

  it('开源版 (P0-12): 没设置过时, 所有后台连接都不发', () => {
    for (const c of OPEN.filter((x) => x.optional)) {
      expect(networkCategoryState(c.id, {}, OPEN).allowed, c.id).toBe(false);
    }
    for (const id of BACKGROUND) {
      expect(networkCategoryState(id, {}, OPEN).status, id).not.toBe('on');
    }
    /* 崩溃报告 / 线路测速在开源版里根本没有, 用户打开也不发 */
    expect(networkCategoryState('crash-reports', { allow: { 'crash-reports': true } }, OPEN).status).toBe('unavailable');
    expect(networkCategoryState('edge-probe', { allow: { 'edge-probe': true } }, OPEN).status).toBe('unavailable');
    /* 手机连接: 开源版出厂关, 用户自己打开才连 */
    expect(networkCategoryState('relay', {}, OPEN).status).toBe('off');
    expect(networkCategoryState('relay', { allow: { relay: true } }, OPEN).allowed).toBe(true);
    /* 检查更新只在点按钮时 */
    expect(networkCategoryState('update-check', {}, OPEN).status).toBe('on-demand');
  });

  it('商业版: 后台连接出厂开, 单项可关', () => {
    for (const id of BACKGROUND) {
      expect(networkCategoryState(id, {}, STANDARD).status, id).toBe('on');
    }
    expect(networkCategoryState('relay', { allow: { relay: false } }, STANDARD).status).toBe('off');
  });

  it('总开关只管后台连接, 不管你操作时才连的', () => {
    const prefs = { optionalOff: true, allow: { relay: true } };
    for (const id of BACKGROUND) {
      expect(networkCategoryState(id, prefs, STANDARD).status, id).toBe('master-off');
    }
    expect(networkCategoryState('model-provider', prefs, STANDARD)).toEqual({ allowed: true, status: 'on-demand' });
    expect(networkCategoryState('account', prefs, STANDARD).allowed).toBe(true);
  });
});

describe('最近连接记录', () => {
  beforeEach(() => __resetNetworkActivity());

  it('只记主机, 不记路径和查询参数', () => {
    expect(hostOf('https://api.openai.com/v1/chat/completions?key=sk-x')).toBe('api.openai.com');
    expect(hostOf('wss://mevrel.com/relay/api/v1/relay')).toBe('mevrel.com');
    expect(hostOf('codex')).toBe('codex');
    noteNetworkActivity('model-provider', 'https://api.deepseek.com/chat/completions?x=1', 1000);
    expect(recentNetworkActivity()[0]).toMatchObject({ category: 'model-provider', host: 'api.deepseek.com', count: 1 });
  });

  it('一分钟内同类同主机合并计数, 超过一分钟另起一条', () => {
    noteNetworkActivity('relay', 'https://mevrel.com/a', 1000);
    noteNetworkActivity('relay', 'https://mevrel.com/b', 30_000);
    noteNetworkActivity('relay', 'https://mevrel.com/c', 200_000);
    const recent = recentNetworkActivity();
    expect(recent).toHaveLength(2);
    expect(recent[1]).toMatchObject({ count: 2, at: 1000, lastAt: 30_000 });
    expect(recent[0]).toMatchObject({ count: 1, at: 200_000 });
  });

  it('模型请求打到官方网关算「账号与订阅」', () => {
    noteNetworkActivity('model-provider', 'https://gateway.mevrel.com/n1/chat/completions', 1);
    expect(recentNetworkActivity()[0].category).toBe('account');
  });

  it('环形缓冲有上限', () => {
    for (let i = 0; i < 500; i++) noteNetworkActivity('agent-tools', `https://h${i}.example.com/`, i * 120_000);
    expect(recentNetworkActivity().length).toBeLessThanOrEqual(200);
    expect(recentNetworkActivity()[0].host).toBe('h499.example.com');
  });

  it('axios 拦截器: 每次请求记一笔, 拿到的是最终地址', () => {
    let interceptor: ((cfg: any) => any) | null = null;
    const client = { interceptors: { request: { use: (fn: (cfg: any) => any) => { interceptor = fn; } } } };
    tapAxiosNetworkActivity(client, 'model-provider');
    const cfg = { baseURL: 'https://api.moonshot.cn/v1', url: '/chat/completions' };
    expect(interceptor!(cfg)).toBe(cfg);
    expect(recentNetworkActivity()[0]).toMatchObject({ category: 'model-provider', host: 'api.moonshot.cn' });
  });
});
