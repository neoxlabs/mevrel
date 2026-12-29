/**
 * Mode body prompts. Mevrel Open only has Code mode, so there are no Work / Pilot
 * prompt bodies; sections.ts falls back to the general (coding) prompt.
 */
export type ModeBodyPrompt = (language: 'zh' | 'en') => string;

export const MODE_BODY_PROMPTS: Partial<Record<'work' | 'pilot', ModeBodyPrompt>> = {};
