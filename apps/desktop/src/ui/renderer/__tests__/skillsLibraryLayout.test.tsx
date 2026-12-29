import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SettingsContext } from '../pages/settings/SettingsContext';
import SkillsTab from '../pages/settings/tabs/SkillsTab';

vi.mock('../hooks/useI18n', () => ({
  useI18n: () => ({ language: 'en' }), getGlobalLanguage: () => 'en', defaultIsZh: () => false,
}));
vi.mock('../pages/settings/tabs/SkillDetailView', () => ({ SkillDetailView: () => null }));
vi.mock('../pages/settings/tabs/SkillEditForm', () => ({ SkillEditForm: () => null }));

const skill = { id: 'release-notes', source: 'user', metadata: { name: 'Notes', description: 'Weekly notes' } };
function page(changes: Record<string, unknown> = {}) {
  const value = {
    skillFilterSource: 'mine', skillFilterCategory: 'all', skillsLoading: false, skillsLoadFailed: false,
    hasManagedSkills: false, skillGroups: { mine: [], installed: [] }, installedMetas: {}, ...changes,
  };
  return renderToStaticMarkup(<SettingsContext.Provider value={value}><SkillsTab /></SettingsContext.Provider>);
}

describe('Skills management layout', () => {
  it('shows one compact set of real actions and hides filters on first use', () => {
    const html = page();
    expect(html).toContain('No skills of your own yet');
    expect(html.match(/>Create skill<\/button>/g)).toHaveLength(1);
    expect(html.match(/>Import skills<\/button>/g)).toHaveLength(1);
    expect(html).not.toContain('Search skills');
    expect(html).not.toContain('nx-empty__art');
    expect(html).toContain('Automations');
  });

  it('keeps all filters and offers reset instead of first-use onboarding on an empty filtered result', () => {
    const html = page({ hasManagedSkills: true, skillFilterSource: 'workspace' });
    expect(html).toContain('No matching skills');
    expect(html).toContain('Clear filters');
    expect(html).toContain('Search skills');
    expect(html).not.toContain('No skills of your own yet');
  });

  it('reports loading and read errors separately from a confirmed empty library, without hiding automations', () => {
    const loading = page({ skillsLoading: true });
    const failure = page({ skillsLoadFailed: true });
    expect(loading).toContain('Loading skills');
    expect(failure).toContain('Retry');
    for (const html of [loading, failure]) {
      expect(html).not.toContain('No skills of your own yet');
      expect(html).toContain('Automations');
    }
  });

  it('retains known rows on a failed refresh and keeps detail and edit as independent keyboard targets', () => {
    const html = page({ hasManagedSkills: true, skillsLoadFailed: true, skillGroups: { mine: [skill], installed: [] } });
    expect(html).toContain('Retry');
    expect(html).toContain('View Notes details');
    expect(html).toContain('title="Edit"');
    expect(html).not.toContain('role="button"');
    expect(html).not.toContain('No matching skills');
  });
});
