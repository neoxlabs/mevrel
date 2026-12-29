import {describe,it,expect,vi} from 'vitest';
import {win32 as p} from 'node:path';
import {findWindowsApp,resolveWindowsAgent,type WindowsInstallFs} from '../windowsInstall.js';
import {approvedWindowsAumid,parseStoreAppIds,storeUri} from '../windowsStoreApps.js';
import {windowsConsoleCommand} from '../consoleCommand.js';
import {hubAgentSettings} from '../settings.js';
vi.mock('../settings.js',()=>({hubAgentSettings:vi.fn(()=>({}))}));
const home='C:\\Users\\A User', local=p.join(home,'AppData','Local'), npm=p.join(home,'AppData','Roaming','npm');
const program='C:\\Program Files', node=p.join(program,'nodejs','node.exe'), app=p.join(local,'Programs','ZCode','ZCode.exe');
const entry=p.join(p.dirname(app),'resources','glm','zcode.cjs'), provider=p.join(p.dirname(app),'resources','config','provider','zcode-builtin.json');
const env={Path:'"C:\\Program Files\\nodejs";'+p.join(local,'Microsoft','WindowsApps'),ProgramFiles:program,LocalAppData:local};
function fixture(files:string[],manifests:Record<string,unknown>={},nodeEntries:string[]=[]):WindowsInstallFs {
  return {isFile:q=>files.some(f=>f.toLowerCase()===q.toLowerCase()),readManifest:q=>manifests[q],isNodeEntry:q=>nodeEntries.includes(q)};
}
describe('Windows per-user / machine Agent Hub discoveries (never execute a program)',()=>{
  it('honours LocalAppData, Program Files, spaced paths and case-insensitive env keys',()=>{
    expect(findWindowsApp('zcode',env,home,fixture([app]))).toBe(app);
    const wb=p.join(program,'WorkBuddy','WorkBuddy.exe');
    expect(findWindowsApp('workbuddy',env,home,fixture([wb]))).toBe(wb);
    expect(findWindowsApp('unknown',env,home,fixture([wb]))).toBeNull();
  });
  it('separates desktop-only / missing Node / ready bundled CLI and its own provider file',()=>{
    const guiOnly=fixture([app]);expect(resolveWindowsAgent('zcode','zcode',env,home,guiOnly)).toMatchObject({ok:false,reason:expect.stringContaining('桌面')});
    expect(resolveWindowsAgent('zcode','zcode',env,home,fixture([app,entry]))).toMatchObject({ok:false,reason:expect.stringContaining('node.exe')});
    expect(resolveWindowsAgent('zcode','zcode',env,home,fixture([app,entry,provider,node]))).toEqual({ok:true,file:node,prefixArgs:[entry],providerFile:provider});
    expect(resolveWindowsAgent('zcode','zcode',env,home,fixture([node]))).toMatchObject({ok:false});
  });
  for(const [id,tool,name,bin] of [
    ['claude_code','claude','@anthropic-ai/claude-code','bin/claude.exe'],
    ['codex','codex','@openai/codex','bin/codex.js'],
    ['opencode','opencode','opencode-ai','./bin/opencode'],
  ])it('uses the real Windows npm package entry rather than passing '+tool+'.cmd to spawn',()=>{
    const pkg=p.join(npm,'node_modules',name), entry=p.join(pkg,bin);
    const files=[node,p.join(npm,tool+'.cmd'),entry];
    if(id==='codex'||id==='claude_code') files.push(p.join(local,'Microsoft','WindowsApps',tool+'.exe'));
    const io=fixture(files,{[p.join(pkg,'package.json')]:{name,bin:{[tool]:bin}}},[entry]);
    expect(resolveWindowsAgent(id,tool,env,home,io)).toEqual({ok:true,file:bin.endsWith('.exe')?entry:node,prefixArgs:bin.endsWith('.exe')?[]:[entry]});
  });
  it('never executes an unrecognised shim, arbitrary manifest target, or extensionless non-Node file',()=>{
    const pkg=p.join(npm,'node_modules','opencode-ai'), shim=p.join(npm,'opencode.cmd');
    for(const bin of ['..\\not-ours.js','bin/unknown','bin/unknown.cmd','C:\\outside.js']){
      const io=fixture([node,shim,p.resolve(pkg,bin)],{[p.join(pkg,'package.json')]:{name:'opencode-ai',bin:{opencode:bin}}});
      expect(resolveWindowsAgent('opencode','opencode',env,home,io)).toMatchObject({ok:false});
    }
  });
  it('only accepts verified Store package family and GUI app id; Store GUI is not a CLI',()=>{
    const c='OpenAI.Codex_2p2nqsd0c76g0!App', a='Claude_pzs8sxrjxfjjc!Claude';
    expect(parseStoreAppIds(JSON.stringify([a,c,'OpenAI.Codex_untrusted!App','OpenAI.Codex_2p2nqsd0c76g0!Helper']))).toEqual({claude_code:a,codex:c});
    expect(approvedWindowsAumid('codex','OpenAI.Codex_2p2nqsd0c76g0!Helper')).toBe(false);
    expect(approvedWindowsAumid('zcode',a)).toBe(false);
    expect(storeUri(c)).toBe('shell:AppsFolder\\'+c);
    expect(resolveWindowsAgent('codex','codex',env,home,fixture([p.join(local,'Microsoft','WindowsApps','codex.exe')]))).toMatchObject({ok:false});
  });
  it('builds native cmd.exe syntax for a bundled CLI; no Unix exec/env or guessed GUI launch',()=>{
    const r=windowsConsoleCommand('zcode',{action:'resume',sessionId:'sess_abc'},env,home,fixture([app,node,entry,provider]));
    expect(r).toMatchObject({ok:true,command:`set "ZCODE_BUILTIN_PROVIDER_CONFIG_FILE=${provider}" && "${node}" "${entry}" "--resume" "sess_abc" & exit`});
    expect(windowsConsoleCommand('zcode',{},env,home,fixture([app]))).toMatchObject({ok:false});
  });
  it('secrets never appear in Windows console and unrepresentable cmd paths fail closed',()=>{
    vi.mocked(hubAgentSettings).mockReturnValueOnce({proxyMode:'custom',proxyUrl:'http://someone:secret@host.example:8080'});
    expect(windowsConsoleCommand('zcode',{},env,home,fixture([app,node,entry]))).toMatchObject({ok:false});
    const bad='C:\\Work%NAME%';const exe=p.join(bad,'pi.exe');
    expect(windowsConsoleCommand('pi',{}, {Path:bad},home,fixture([exe]))).toMatchObject({ok:false});
  });
});
