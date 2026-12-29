/**
 * Compatibility re-export — platform modules live in @mevrel/platform.
 * Kept so existing `@mevrel/core/platform/cliLogger.js` import paths still resolve
 * (ink vendor, desktop, cli still import via the core path).
 */
export * from '@mevrel/kernel/platform/cliLogger.js';
