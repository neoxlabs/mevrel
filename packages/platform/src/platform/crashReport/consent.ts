import * as fs from 'node:fs';
import * as path from 'node:path';
import { DISTRIBUTION } from '@mevrel/kernel/platform/distribution.js';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { loadConfig, saveConfig } from '../../utils/config.js';

export interface CrashConsentConfig {
  crashReports?: boolean;
  crashReportsDecided?: boolean;
  hasSeenOnboarding?: boolean;
}

export type CrashConsentDecision =
  | { action: 'none' }
  | { action: 'ask'; patch?: Partial<CrashConsentConfig> }
  | { action: 'keep'; patch: Partial<CrashConsentConfig> };

/** 纯判断 (单测用) */
export function decideCrashConsent(input: {
  cfg: CrashConsentConfig;
  installIdExists: boolean;
  officialServices: boolean;
}): CrashConsentDecision {
  const { cfg } = input;
  if (!input.officialServices) return { action: 'none' };
  if (cfg.crashReportsDecided === true) return { action: 'none' };
  if (cfg.crashReportsDecided === false) return { action: 'ask' };
  const existing = typeof cfg.crashReports === 'boolean' || cfg.hasSeenOnboarding === true || input.installIdExists;
  if (existing) return { action: 'keep', patch: { crashReportsDecided: true } };
  return { action: 'ask', patch: { crashReports: false, crashReportsDecided: false } };
}

let pendingAsk = false;

export function initCrashReportConsent(home: string = neoxHome()): boolean {
  try {
    const cfg = loadConfig();
    const decision = decideCrashConsent({
      cfg,
      installIdExists: fs.existsSync(path.join(home, 'crash-report', 'install-id')),
      officialServices: DISTRIBUTION.officialServices,
    });
    if (decision.action !== 'none' && decision.patch) {
      saveConfig({ ...cfg, ...decision.patch });
    }
    pendingAsk = decision.action === 'ask';
  } catch {
    pendingAsk = false;
  }
  return pendingAsk;
}

export function shouldAskCrashReportConsent(): boolean {
  return pendingAsk;
}

/** 用户在首启弹窗里选完。 */
export function answerCrashReportConsent(allow: boolean): void {
  pendingAsk = false;
  const cfg = loadConfig();
  cfg.crashReports = allow === true;
  cfg.crashReportsDecided = true;
  saveConfig(cfg);
}
