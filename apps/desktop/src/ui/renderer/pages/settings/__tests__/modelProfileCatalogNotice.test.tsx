import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { catalogViewState, classifyCatalogReadError, type CatalogViewState } from '../utils/modelProfileCatalogState';
import { ModelProfileCatalogNotice } from '../tabs/ModelProfileCatalogNotice';

const label = (state: CatalogViewState, zh = true) => renderToStaticMarkup(
  <ModelProfileCatalogNotice state={state} zh={zh} retry={() => {}} />,
);
describe('model adaptation catalog feedback', () => {
  it('does not turn a signed-out or healthy empty catalog into a service failure', () => {
    expect(catalogViewState('ready', 0, false, {loading:false, stale:true})).toBe('ready');
    expect(catalogViewState('ready', 0, true, {loading:false, stale:false})).toBe('ready');
    expect(label('ready')).toContain('暂无可调整的聊天模型');
  });
  it('distinguishes subscription refresh failures from local IPC errors; keeps valid local rows usable', () => {
    const unavailable = {loading:false, stale:true};
    expect(catalogViewState('ready', 0, true, unavailable)).toBe('membership-error');
    expect(catalogViewState('ready', 2, true, unavailable)).toBe('ready');
    expect(catalogViewState('read-error', 0, true, unavailable)).toBe('read-error');
    expect(label('membership-error')).toContain('请检查网络连接后重试');
    expect(label('read-error')).toContain('未能读取本地模型配置');
  });
  it('keeps missing IPC handlers distinct from file read errors without exposing raw exceptions', () => {
    expect(classifyCatalogReadError(new Error("No handler registered for 'model-profile:get-all'"))).toBe('desktop-unavailable');
    expect(classifyCatalogReadError(new Error('disk read error'))).toBe('read-error');
    expect(label('desktop-unavailable', false)).toContain('Quit and reopen');
    expect(label('cloud-not-applied')).toContain('未载入已获取的订阅模型');
  });
  it('shows pending without a retry button until the refresh completes', () => {
    expect(catalogViewState('ready', 0, true, {loading:true,stale:true})).toBe('loading');
    expect(label('loading')).not.toContain('<button');
    expect(label('membership-error')).toContain('<button');
  });
});
