import React, { useEffect } from 'react';
import { confirmAsync } from './confirmEvents';
import Icons from './Icons';
import { getGlobalLanguage } from '../hooks/useI18n';

const CrashConsentCheckbox: React.FC<{ zh: boolean; onChange: (v: boolean) => void }> = ({ zh, onChange }) => {
  const [checked, setChecked] = React.useState(false);
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => { setChecked(e.target.checked); onChange(e.target.checked); }}
      />
      <span>{zh ? '发送崩溃报告' : 'Send crash reports'}</span>
    </label>
  );
};

/* 模块级: AppShell 两个分支 (有 / 没有工作区) 各挂一个, 切换时重挂也只问一次 */
let askedThisLaunch = false;

export function CrashConsentHost(): null {
  useEffect(() => {
    if (askedThisLaunch) return;
    askedThisLaunch = true;
    const bridge = (window as any)?.neox;
    if (typeof bridge?.getCrashReportConsent !== 'function') return;
    /* 不在 cleanup 里取消: StrictMode 下 effect 会先卸一次再跑, 标记已置位, 取消了就永远不弹 */
    void (async () => {
      let ask = false;
      try { ask = (await bridge.getCrashReportConsent())?.ask === true; } catch { return; }
      if (!ask) return;
      const zh = getGlobalLanguage() === 'zh';
      let allow = false;
      const ok = await confirmAsync({
        icon: <Icons.Shield />,
        title: zh ? '帮我们修 bug？' : 'Help us fix bugs?',
        message: <CrashConsentCheckbox zh={zh} onChange={(v) => { allow = v; }} />,
        description: zh
          ? '崩溃或卡住时发送错误信息和调用栈, 已去掉路径、密钥、IP 和邮箱, 不含对话和文件内容。可在 设置 › 网络活动 里随时更改。'
          : 'When the app crashes or freezes, send the error and stack trace with paths, keys, IPs and emails removed. No conversations or file contents. Change it any time in Settings › Network activity.',
        confirmLabel: zh ? '继续' : 'Continue',
        cancelLabel: zh ? '不发送' : 'Don’t send',
      });
      try { await bridge.answerCrashReportConsent?.(ok && allow); } catch { /* 下次启动再问 */ }
    })();
  }, []);

  return null;
}
