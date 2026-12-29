import { describe, expect, it } from 'vitest';
import { indicatorLabel, latestRequest, profileKey, resolveProfileIndicator } from '../utils/modelProfileSelection';

const x = { providerId: 'factory', model: 'model:x' };
const y = { providerId: 'factory', model: 'model-y' };
const catalog = [x, y];

describe('settings model identity (not a chat selection action)', () => {
  it('returning to X after choosing Y elsewhere marks the actual composer X', () => {
    expect(resolveProfileIndicator(catalog, 'factory:model:x', 'factory:model-y', y)).toEqual({ entry: x, source: 'runtime' });
  });
  it('a missing runtime model never labels the global last pick as in-use', () => {
    expect(resolveProfileIndicator(catalog, null, 'factory:model-y', y).entry).toBeNull();
    expect(resolveProfileIndicator(catalog, 'route:unknown', 'factory:model-y', y).entry).toBeNull();
  });
  it('before a workspace opens, labels last selection or configured default honestly', () => {
    expect(resolveProfileIndicator(catalog, undefined, 'factory:model-y', x)).toEqual({ entry: y, source: 'last' });
    expect(resolveProfileIndicator(catalog, undefined, '', x)).toEqual({ entry: x, source: 'default' });
    expect(indicatorLabel('last', true)).not.toBe(indicatorLabel('runtime', true));
  });
  it('a missing current model can coexist with a nonempty catalog and a distinct editable target', () => {
    expect(resolveProfileIndicator(catalog, undefined, null, null).entry).toBeNull();
    expect(catalog.map(profileKey)).toHaveLength(2);
    expect(profileKey({model:'x', providerId:'p'})).not.toEqual(profileKey({model:'x', providerId:'q'}));
  });
  it('rejects late A after B is read and late responses after unmount', async () => {
    const gate = latestRequest(); let display = ''; let finish!: () => void;
    const validA = gate.start();
    const a = new Promise<void>(r => { finish = r; }).then(() => { if (validA()) display = 'A'; });
    const validB = gate.start(); if (validB()) display = 'B';
    finish(); await a; expect(display).toBe('B');
    gate.cancel(); expect(validB()).toBe(false);
  });
});
