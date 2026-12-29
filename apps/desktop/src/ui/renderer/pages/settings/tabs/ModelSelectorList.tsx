import React, { useEffect, useRef, useState } from 'react';
import { ModelBrandMark, ModelKindTag, friendlyModelListError } from './ModelRowMeta';

export interface ModelSelectorListProps {
  zh: boolean;
  formModels: string[];
  sessionKnownModels: string[];
  remoteModelOptions: string[];
  remoteModelOptionKeys: Set<string>;
  remoteModelsAvailableToImport: string[];
  remoteModelsLoading: boolean;
  remoteModelsError: string | null;
  modelSearchQuery: string;
  onSearchChange: (q: string) => void;
  apiModelOptionIds: string[];
  onToggleModel: (id: string) => void;
  onAddCustomModel: (id: string) => void;
  onImportAll: () => void;
  onClearAll: () => void;
  onRefetch: () => void;
  onResetSessionKnown?: (models: string[]) => void;
  tabKey?: number;
  selectedExtra?: (id: string) => React.ReactNode;
  selectedMuted?: (id: string) => boolean;
  containerRef?: React.RefObject<HTMLDivElement | null>;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

/**
 * BYOK 模型清单：
 *   · 初始已选与手动添加的模型锚定在前，其余接口模型在后；
 *   · 勾选 / 取消勾选只在原地翻状态，绝不瞬移跳行，避免「点了复选框底下仍是相反状态」的错觉；
 *   · 整行零死区：padding 全部收进按钮内，从最左像素到最右像素均可稳定触发切换。
 */
export const ModelSelectorList: React.FC<ModelSelectorListProps> = ({
  zh,
  formModels,
  sessionKnownModels,
  remoteModelOptions,
  remoteModelOptionKeys,
  remoteModelsAvailableToImport,
  remoteModelsLoading,
  remoteModelsError,
  modelSearchQuery,
  onSearchChange,
  apiModelOptionIds,
  onToggleModel,
  onAddCustomModel,
  onImportAll,
  onClearAll,
  onRefetch,
  onResetSessionKnown,
  tabKey,
  selectedExtra,
  selectedMuted,
  containerRef,
  inputRef,
}) => {
  const [selectedOnly, setSelectedOnly] = useState(false);
  const lastTabKeyRef = useRef<number | undefined>(tabKey);

  useEffect(() => {
    if (tabKey === undefined || lastTabKeyRef.current === tabKey) return;
    lastTabKeyRef.current = tabKey;
    setSelectedOnly(false);
    onResetSessionKnown?.(formModels);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabKey]);

  const q = modelSearchQuery.trim().toLowerCase();
  const selectedKeys = new Set(formModels.map((m) => m.toLowerCase()));
  const selectedByLower = new Map(formModels.map((m) => [m.toLowerCase(), m]));
  const hasApiList = remoteModelOptions.length > 0;
  const effectiveSelectedOnly = selectedOnly && formModels.length > 0;

  const unifiedIds: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (rawId: string) => {
    const clean = rawId.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    unifiedIds.push(selectedByLower.get(key) ?? clean);
  };
  for (const m of sessionKnownModels) pushUnique(m);
  for (const m of formModels) {
    if (!remoteModelOptionKeys.has(m.toLowerCase())) pushUnique(m);
  }
  for (const m of remoteModelOptions) pushUnique(m);
  for (const m of formModels) pushUnique(m);

  const visibleIds = unifiedIds.filter((id) => {
    if (effectiveSelectedOnly && !selectedKeys.has(id.toLowerCase())) return false;
    if (q && !id.toLowerCase().includes(q)) return false;
    return true;
  });

  const listErr = remoteModelsError ? friendlyModelListError(String(remoteModelsError), zh) : null;
  const manualId = (() => {
    const id = modelSearchQuery.trim();
    if (!id) return '';
    const l = id.toLowerCase();
    if (formModels.some((m) => m.toLowerCase() === l)) return '';
    if (remoteModelOptionKeys.has(l)) return '';
    return id;
  })();

  const hasExtraCol = Boolean(selectedExtra);

  return (
    <div className="form-field full-width">
      <div ref={containerRef} className="nx-mlist">
        <div className="nx-mlist__head">
          <span className="nx-mlist__title">{zh ? `已选 ${formModels.length}` : `${formModels.length} selected`}</span>
          {hasApiList && (
            <span className="nx-mlist__status">{zh ? `接口返回 ${remoteModelOptions.length} 个` : `${remoteModelOptions.length} from API`}</span>
          )}
          {hasApiList && formModels.length > 0 && (
            <button
              type="button"
              className={`nx-mlist__filter${effectiveSelectedOnly ? ' is-on' : ''}`}
              aria-pressed={effectiveSelectedOnly}
              onClick={() => setSelectedOnly((v) => !v)}
            >
              {zh ? '仅看已选' : 'Selected only'}
            </button>
          )}
          {hasApiList && remoteModelsAvailableToImport.length > 0 ? (
            <button type="button" className="nx-mlist__all" onClick={onImportAll}>
              {zh ? '全部加入' : 'Add all'}
            </button>
          ) : hasApiList && formModels.length > 0 ? (
            <button type="button" className="nx-mlist__all" onClick={() => { setSelectedOnly(false); onClearAll(); }}>
              {zh ? '全不选' : 'Clear all'}
            </button>
          ) : null}
          {hasApiList && (
            <button
              type="button"
              className="nx-mlist__refresh"
              disabled={remoteModelsLoading}
              onClick={onRefetch}
              title={zh ? '重新获取' : 'Refetch'}
              aria-label={zh ? '重新获取' : 'Refetch'}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" /><path d="M21 3v5h-5" />
              </svg>
            </button>
          )}
        </div>

        <div className="nx-mlist__search">
          <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden>
            <circle cx="6.2" cy="6.2" r="3.9" /><path d="m9.2 9.2 3 3" />
          </svg>
          <input
            ref={inputRef}
            className="nx-bare-input"
            type="text"
            value={modelSearchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key !== 'Enter') return;
              e.preventDefault();
              const exact = apiModelOptionIds.find((id) => id.toLowerCase() === q);
              if (exact) onToggleModel(exact);
              else if (apiModelOptionIds.length > 0 && !q.includes(',') && !q.includes(';')) onToggleModel(apiModelOptionIds[0]);
              else if (manualId) onAddCustomModel(manualId);
              onSearchChange('');
            }}
            placeholder={hasApiList
              ? (zh ? '搜索，或输入/粘贴多个模型 ID（逗号分隔）回车添加' : 'Search, or type/paste model IDs (comma-separated) + Enter')
              : (zh ? '输入或粘贴模型 ID（支持逗号分隔），回车添加' : 'Type or paste model IDs (comma-separated), press Enter')}
            autoComplete="off"
            spellCheck={false}
          />
          {manualId && (
            <button
              type="button"
              className="nx-mlist__all"
              style={{ flex: 'none' }}
              onClick={() => { onAddCustomModel(manualId); onSearchChange(''); }}
            >
              {zh ? '+ 添加' : '+ Add'}
            </button>
          )}
        </div>

        <div className="nx-mlist__body">
          {manualId && (
            <button type="button" className="nx-mlist__row is-add" onClick={() => { onAddCustomModel(manualId); onSearchChange(''); }}>
              <span className="nx-mlist__check" aria-hidden>+</span>
              <span className="nx-mlist__name">{zh ? `添加「${manualId}」` : `Add "${manualId}"`}</span>
            </button>
          )}
          {visibleIds.map((id) => {
            const on = selectedKeys.has(id.toLowerCase());
            const muted = on && !!selectedMuted?.(id);
            return (
              <div key={id.toLowerCase()} className={`nx-mlist__row${on ? ' is-on' : ''}${muted ? ' is-muted' : ''}`}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  className={`nx-mlist__hit${hasExtraCol && !on ? ' is-pad-eye' : ''}`}
                  onClick={() => onToggleModel(id)}
                  title={id}
                >
                  <span className="nx-mlist__check" aria-hidden>
                    {on && (
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="m5 12 5 5L20 7" />
                      </svg>
                    )}
                  </span>
                  <ModelBrandMark id={id} />
                  <span className="nx-mlist__name">{id}</span>
                  <ModelKindTag id={id} zh={zh} />
                </button>
                {hasExtraCol && on && selectedExtra?.(id)}
              </div>
            );
          })}
          {visibleIds.length === 0 && !manualId && hasApiList && (
            <div className="nx-mlist__empty">{zh ? '没有匹配的模型，可直接输入完整模型 ID 回车添加' : 'No matching models — type a full model ID and press Enter'}</div>
          )}
          {!hasApiList && (
            <div className={`nx-mlist__fetch${remoteModelsLoading ? ' is-busy' : ''}`}>
              <span
                className={`nx-mlist__fetch-msg${listErr && !listErr.soft && !remoteModelsLoading ? ' is-error' : ''}${remoteModelsLoading ? ' neox-text-shimmer' : ''}`}
                title={remoteModelsError ? String(remoteModelsError) : undefined}
              >
                {remoteModelsLoading
                  ? (zh ? '正在获取模型列表…' : 'Fetching models…')
                  : listErr?.text || (zh ? '还没获取模型列表' : 'Model list not fetched yet')}
              </span>
              {!remoteModelsLoading && (
                <button type="button" className="apb" onClick={onRefetch}>
                  {remoteModelsError ? (zh ? '重新获取' : 'Retry') : (zh ? '获取模型' : 'Fetch models')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
