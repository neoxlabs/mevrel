/** 11-29 端口面板: lsof / netstat 解析、dev server 过滤、取标题 (不起进程不出网) */
import { describe, it, expect } from 'vitest';
import { devCandidates, parseLsof, parseNetstat, prettyCommand, titleOf } from '../devPorts.js';

const LSOF = `COMMAND     PID        USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
rapportd    613 lmk    8u  IPv4 0x1      0t0  TCP *:58856 (LISTEN)
python3.1   723 lmk   12u  IPv4 0x2      0t0  TCP 127.0.0.1:8011 (LISTEN)
VivoSyncS   724 lmk   21u  IPv4 0x3      0t0  TCP 127.0.0.1:9996 (LISTEN)
ControlCe  1391 lmk   11u  IPv4 0x4      0t0  TCP *:7000 (LISTEN)
node       6367 lmk   29u  IPv4 0x5      0t0  TCP 127.0.0.1:5173 (LISTEN)
node       6367 lmk   30u  IPv6 0x6      0t0  TCP [::1]:5173 (LISTEN)
node       6368 lmk   31u  IPv4 0x7      0t0  TCP 127.0.0.1:64958 (LISTEN)
Electron   7484 lmk   46u  IPv4 0x8      0t0  TCP 127.0.0.1:41799 (LISTEN)
com.docke  900 lmk   46u  IPv6 0x9      0t0  TCP *:3000 (LISTEN)
`;

describe('parseLsof', () => {
  it('同端口 v4 / v6 合一, 取 host', () => {
    const r = parseLsof(LSOF);
    expect(r.filter((x) => x.port === 5173)).toEqual([{ port: 5173, pid: 6367, command: 'node', host: '127.0.0.1' }]);
    expect(r.find((x) => x.port === 3000)?.host).toBe('*');
  });
});

describe('devCandidates', () => {
  it('只留开发运行时、非临时端口、非自己', () => {
    const r = devCandidates(parseLsof(LSOF), new Set([7484]), new Set([8011]));
    expect(r.map((x) => x.port)).toEqual([3000, 5173]);
  });
});

describe('parseNetstat', () => {
  it('windows: LISTENING 行 + tasklist 进程名', () => {
    const ns = '  Proto  Local Address          Foreign Address        State           PID\r\n  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       4120\r\n  TCP    127.0.0.1:5432         0.0.0.0:0              ESTABLISHED     88\r\n';
    const tl = '"node.exe","4120","Console","1","52,000 K"\r\n';
    expect(parseNetstat(ns, tl)).toEqual([{ port: 3000, pid: 4120, command: 'node', host: '0.0.0.0' }]);
  });
});

describe('prettyCommand', () => {
  it('lsof 截断名 → 人话', () => {
    expect(prettyCommand('python3.1')).toBe('Python');
    expect(prettyCommand('com.docke')).toBe('Docker');
    expect(prettyCommand('bun')).toBe('Bun');
  });
});

describe('titleOf', () => {
  it('取 <title>, 压空白', () => {
    expect(titleOf('<html><head><title>\n  Vite + React \n</title>')).toBe('Vite + React');
    expect(titleOf('<html>')).toBeUndefined();
  });
});
