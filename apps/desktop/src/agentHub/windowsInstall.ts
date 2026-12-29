/** Known local installs only. No recursive drive search, no shell, no reading accounts. */
import * as fs from 'node:fs';
import { win32 as p } from 'node:path';

export type WindowsInstallFs = {
  isFile(file: string): boolean;
  readManifest(file: string): unknown;
  isNodeEntry?(file: string): boolean;
};
export const windowsInstallFs: WindowsInstallFs = {
  isFile(file) { try { return fs.statSync(file).isFile(); } catch { return false; } },
  isNodeEntry(file) {
    let fd:number|undefined;
    try {
      fd=fs.openSync(file,'r'); const buf=Buffer.alloc(160);
      return /^#![^\r\n]*\bnode(?:\s|$)/.test(buf.subarray(0,fs.readSync(fd,buf,0,buf.length,0)).toString('utf8'));
    } catch { return false; } finally { if(fd!==undefined) fs.closeSync(fd); }
  },
  readManifest(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } },
};
export function winEnv(env: NodeJS.ProcessEnv, name: string): string {
  const exact = env[name];
  if (exact) return exact;
  const key = Object.keys(env).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? env[key] || '' : '';
}

const fixedApps: Record<string, readonly (readonly [string,string])[]> = {
  zcode: [['ZCode','ZCode.exe']], workbuddy: [['WorkBuddy','WorkBuddy.exe']],
  claude_code: [['Claude','Claude.exe'],['AnthropicClaude','Claude.exe']],
  codex: [['Codex','Codex.exe']], antigravity: [['Antigravity','Antigravity.exe'],['Antigravity IDE','Antigravity IDE.exe']],
  kimi_code: [['Kimi','Kimi.exe'],['Kimi Code','Kimi Code.exe']], kiro: [['Kiro','Kiro.exe']],
  deepseek_harness: [['DeepSeek Harness','DeepSeek Harness.exe']],
};
const localAbsolute = (s: string) => /^[a-z]:[\\/]/i.test(s) && !/[\u0000-\u001f]/.test(s);

export function windowsAppRoots(env:NodeJS.ProcessEnv, home:string): string[] {
  const local = winEnv(env,'LOCALAPPDATA') || p.join(home,'AppData','Local');
  return [...new Set([p.join(local,'Programs'),local,winEnv(env,'ProgramW6432'),winEnv(env,'ProgramFiles'),
    winEnv(env,'ProgramFiles(x86)')].filter(localAbsolute))];
}
export function findWindowsApp(id:string, env:NodeJS.ProcessEnv, home:string, io=windowsInstallFs):string|null {
  if (!Object.hasOwn(fixedApps,id)) return null;
  for (const root of windowsAppRoots(env,home)) for (const [dir,exe] of fixedApps[id]) {
    const file=p.join(root,dir,exe);
    if (io.isFile(file)) return file;
  }
  return null;
}

export function windowsBinDirs(env:NodeJS.ProcessEnv, home:string):string[] {
  const fromPath=winEnv(env,'PATH').split(';').map(s=>s.trim().replace(/^"(.*)"$/,'$1'));
  const roaming=winEnv(env,'APPDATA') || p.join(home,'AppData','Roaming');
  const extras=[winEnv(env,'NPM_CONFIG_PREFIX'), p.join(roaming,'npm'), winEnv(env,'PNPM_HOME'),
    p.join(home,'.local','bin'),p.join(home,'.gemini','bin'),p.join(home,'.antigravity','bin'),
    winEnv(env,'VOLTA_HOME') && p.join(winEnv(env,'VOLTA_HOME'),'bin'),
    winEnv(env,'ProgramFiles') && p.join(winEnv(env,'ProgramFiles'),'nodejs'),
    winEnv(env,'NVM_SYMLINK')];
  return [...new Set([...fromPath,...extras].filter(localAbsolute))];
}

const npmBins:Record<string,string> = {
  claude:'@anthropic-ai/claude-code',codex:'@openai/codex',kimi:'@moonshot-ai/kimi-code',codebuddy:'@tencent-ai/codebuddy-code',
  opencode:'opencode-ai',dsh:'@deepseek-ai/dsh',pi:'@earendil-works/pi-coding-agent',npm:'npm',
};

/** Resolve a trusted package's own bin declaration (not a line of cmd.exe code).
 * Loading via node/native exe preserves argv boundaries and works with shell:false. */
function packageBin(dir:string, command:string, io:WindowsInstallFs):string|null {
  const pkg=npmBins[command];
  if (!pkg) return null;
  const pkgDir=p.join(dir,'node_modules',pkg), file=p.join(pkgDir,'package.json');
  const raw=io.readManifest(file) as {name?:string; bin?:string|Record<string,string>}|null;
  if (!raw || raw.name !== pkg) return null;
  const bin=typeof raw.bin==='string' ? raw.bin : raw.bin?.[command];
  if(typeof bin!=='string' || !bin || p.isAbsolute(bin)) return null;
  const entry=p.resolve(pkgDir,bin), rel=p.relative(pkgDir,entry);
  if(!rel || rel==='..' || rel.startsWith('..'+p.sep) || p.isAbsolute(rel) || !io.isFile(entry)) return null;
  return /\.(?:[cm]?js|exe)$/i.test(entry) || (!p.extname(entry) && io.isNodeEntry?.(entry)) ? entry : null;
}
export type WindowsLaunch = {ok:true;file:string;prefixArgs:string[];providerFile?:string} | {ok:false;reason:string};
export function resolveWindowsAgent(id:string, command:string, env:NodeJS.ProcessEnv, home:string, io=windowsInstallFs):WindowsLaunch {
  if (!/^[a-zA-Z0-9_-]+$/.test(command)) return {ok:false,reason:'无效的命令名'};
  const dirs=windowsBinDirs(env,home);
  const native=(name:string) => dirs.map(d=>p.join(d,name+'.exe')).find(f=>io.isFile(f));
  const gui=findWindowsApp(id,env,home,io);
  const nodeEntry=(entry:string,providerFile?:string):WindowsLaunch=>{
    if (/\.exe$/i.test(entry)) return {ok:true,file:entry,prefixArgs:[]};
    const node=native('node');
    if(!node) return {ok:false,reason:`已找到 ${command}，但未找到运行它所需的 node.exe。`};
    return {ok:true,file:node,prefixArgs:[entry],...(providerFile && io.isFile(providerFile) ? {providerFile}: {})};
  };
  for(const dir of dirs) {
    const exe=p.join(dir,command+'.exe');
    // A Store desktop's execution alias can open GUI on --version; prefer its real CLI/npm install.
    const storeAlias = (id === 'claude_code' || id === 'codex' || id === 'zcode') && /[\\/]Microsoft[\\/]WindowsApps(?:[\\/]|$)/i.test(dir);
    if(!storeAlias && io.isFile(exe) && exe.toLowerCase()!==gui?.toLowerCase()) return {ok:true,file:exe,prefixArgs:[]};
    const shim=p.join(dir,command+'.cmd');
    if(!io.isFile(shim)) continue;
    const entry=packageBin(dir,command,io);
    if(entry) return nodeEntry(entry);
  }
  if(id==='zcode' && gui) {
    const resources=p.join(p.dirname(gui),'resources');
    const entry=p.join(resources,'glm','zcode.cjs');
    if(io.isFile(entry)) return nodeEntry(entry,p.join(resources,'config','provider','zcode-builtin.json'));
  }
  return {ok:false,reason:gui ? '已找到桌面客户端，未找到可用的命令行；可打开客户端。' : `未找到可直接运行的 ${command} 命令行。`};
}
