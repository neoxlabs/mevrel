import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ImageGenService } from '../imageGenService.js';

let server: http.Server;
let base = '';
const seen: Array<{ url: string; billing?: string }> = [];

beforeEach(async () => {
  seen.length = 0;
  server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      seen.push({ url: req.url!, billing: req.headers['x-neox-billing'] as string | undefined });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ created: 1, data: [{ b64_json: 'aGk=' }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

function service(): ImageGenService {
  const s = new ImageGenService();
  s.setCloudResolver(() => ({ baseUrl: `${base}/n1`, apiKey: 'k' }));
  /* 本机还配了一家第三方出图 —— 按量组绝不能落到它上面 */
  s.setProvidersResolver(() => [{ id: 'byok-x', name: 'x', baseUrl: 'http://127.0.0.1:1', apiKey: 'b', capabilities: ['image'] } as any]);
  return s;
}

describe('按量组出图', () => {
  it('neox-cloud-payg → 云端网关 + X-Neox-Billing: payg', async () => {
    const out = await service().generate({ model: 'gpt-image-2.6', prompt: 'p', n: 1, providerId: 'neox-cloud-payg' });
    expect(out.mode).toBe('neoxcloud');
    expect(seen).toEqual([{ url: '/n1/images/generations', billing: 'payg' }]);
  });

  it('订阅组 neox-cloud 不带 payg 头 (照旧扣订阅额度)', async () => {
    await service().generate({ model: 'qwen-image-3.0', prompt: 'p', n: 1, providerId: 'neox-cloud' });
    expect(seen).toEqual([{ url: '/n1/images/generations', billing: undefined }]);
  });

  it('按量组 + 档位: 指定渠道压过档位选路, 仍走云端', async () => {
    await service().generate({ model: 'gpt-image-2.6', prompt: 'p', n: 1, providerId: 'neox-cloud-payg', tier: 'standard' });
    expect(seen[0]?.billing).toBe('payg');
  });
});
