import { describe, it, expect } from 'vitest';
import { PROVIDER_PRESETS, getPresetById, isLocalProviderUrl } from '../providerPresets.js';

describe('local LLM provider presets & URL detection', () => {
  it('includes first-class local presets (ollama, lmstudio, vllm, llamacpp) with optionalApiKey', () => {
    for (const id of ['ollama', 'lmstudio', 'vllm', 'llamacpp']) {
      const p = getPresetById(id);
      expect(p).toBeDefined();
      expect(p?.region).toBe('local');
      expect(p?.optionalApiKey).toBe(true);
      expect(isLocalProviderUrl(p?.baseUrl)).toBe(true);
    }
    expect(PROVIDER_PRESETS.filter((p) => p.region === 'local').length).toBeGreaterThanOrEqual(4);
  });

  it('recognizes loopback and RFC1918 LAN URLs as local and rejects public URLs', () => {
    expect(isLocalProviderUrl('http://localhost:11434/v1')).toBe(true);
    expect(isLocalProviderUrl('http://127.0.0.1:1234/v1')).toBe(true);
    expect(isLocalProviderUrl('http://[::1]:8000/v1')).toBe(true);
    expect(isLocalProviderUrl('http://192.168.1.50:8080/v1')).toBe(true);
    expect(isLocalProviderUrl('http://10.0.0.8:11434/v1')).toBe(true);
    expect(isLocalProviderUrl('http://172.20.1.5:8000/v1')).toBe(true);
    expect(isLocalProviderUrl('http://macstudio.local:11434/v1')).toBe(true);

    expect(isLocalProviderUrl('https://api.openai.com/v1')).toBe(false);
    expect(isLocalProviderUrl('https://openrouter.ai/api/v1')).toBe(false);
    expect(isLocalProviderUrl('http://172.32.0.1/v1')).toBe(false);
    expect(isLocalProviderUrl('')).toBe(false);
  });
});
