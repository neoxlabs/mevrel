import React from 'react';
import type { ContextMenuItem } from '../../components/ContextMenu';
import { copyToClipboard } from '../../utils/copyToClipboard';
import { runLocalFileAction } from '../../utils/localFileActions';
import { IconCopy, IconExternal, IconFolder } from '../shell/shellIcons';

export interface SurfaceMenuTab {
  id: string;
  filePath?: string;
  webUrl?: string;
  protectFromBulkClose?: boolean;
  /** Embedded browser pages only bulk-close other pages in their own browser. */
  bulkCloseGroup?: string;
  isActive: boolean;
  onActivate: () => void;
  onClose?: () => void;
}

export function surfaceTabMenuItems(tabs: SurfaceMenuTab[], target: SurfaceMenuTab, isZh: boolean): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  const { filePath, webUrl } = target;
  if (filePath) {
    items.push(
      { id: 'open-file', label: isZh ? '用系统默认应用打开' : 'Open with default app', icon: <IconExternal size={15} />, onClick: () => void runLocalFileAction('open', filePath, isZh) },
      { id: 'reveal-file', label: isZh ? '在文件夹中显示' : 'Show in folder', icon: <IconFolder size={15} />, onClick: () => void runLocalFileAction('reveal', filePath, isZh) },
      { id: 'copy-path', label: isZh ? '复制文件路径' : 'Copy file path', icon: <IconCopy size={15} />, onClick: () => void copyToClipboard(filePath, { what: isZh ? '文件路径' : 'file path' }) },
    );
  } else if (webUrl) {
    items.push({ id: 'copy-address', label: isZh ? '复制网页地址' : 'Copy page URL', icon: <IconCopy size={15} />, onClick: () => void copyToClipboard(webUrl) });
  }
  if (items.length) items.push({ separator: true });

  const rightIndex = tabs.findIndex((tab) => tab.id === target.id);
  const canBulkClose = (tab: SurfaceMenuTab) => tab.id !== target.id && tab.bulkCloseGroup === target.bulkCloseGroup
    && !tab.protectFromBulkClose && !!tab.onClose;
  const others = tabs.filter(canBulkClose);
  const right = rightIndex < 0 ? [] : tabs.slice(rightIndex + 1).filter(canBulkClose);
  const closeMany = (group: SurfaceMenuTab[]) => {
    if (group.some((tab) => tab.isActive)) target.onActivate();
    for (const tab of group) tab.onClose?.();
  };
  items.push(
    { id: 'close-tab', label: isZh ? '关闭标签' : 'Close tab', disabled: !target.onClose, onClick: target.onClose },
    { id: 'close-others', label: isZh ? '关闭其他标签' : 'Close other tabs', disabled: !others.length, onClick: () => closeMany(others) },
    { id: 'close-right', label: isZh ? '关闭右侧标签' : 'Close tabs to the right', disabled: !right.length, onClick: () => closeMany(right) },
  );
  return items;
}
