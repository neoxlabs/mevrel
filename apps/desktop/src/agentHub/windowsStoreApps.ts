/** Store apps are shell registrations, not PATH executables. Query only the
 * packaged desktop clients we know; never run an exe from WindowsApps. */
import { execFile, spawn } from 'node:child_process';
import { win32 as p } from 'node:path';

const families: Readonly<Record<string, readonly [string, string]>> = {
  claude_code:['Claude','Claude_pzs8sxrjxfjjc'], codex:['OpenAI.Codex','OpenAI.Codex_2p2nqsd0c76g0'],
};
const guiNames: Readonly<Record<string, RegExp>> = {claude_code: /^Claude$/i, codex:/^App$/i};
export const storeUri = (id:string) => 'shell:AppsFolder\\'+id;
export function approvedWindowsAumid(agent:string, value:string): boolean {
  const entry=families[agent];
  if(!Object.hasOwn(families,agent) || !entry || typeof value!=='string') return false;
  const parts=value.split('!');
  return parts.length===2 && parts[0].toLowerCase()===entry[1].toLowerCase() && guiNames[agent].test(parts[1]);
}
type Aumids = Record<string,string>;
// Literal, read-only lookup. No agent ids, paths or arguments from the renderer are interpolated.
const query=`$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);
$ids=@(); foreach($entry in @(@('Claude','Claude_pzs8sxrjxfjjc'),@('OpenAI.Codex','OpenAI.Codex_2p2nqsd0c76g0'))){
  $pkg=Get-AppxPackage -Name $entry[0] | Where-Object { $_.PackageFamilyName -eq $entry[1] } | Select-Object -First 1;
  if($pkg){$manifest=Get-AppxPackageManifest -Package $pkg.PackageFullName;foreach($app in $manifest.Package.Applications.Application){$ids+=($pkg.PackageFamilyName+'!'+$app.Id)}}
}; $ids+=@(Get-StartApps | Where-Object { $_.AppID -like 'Claude_pzs8sxrjxfjjc!*' -or $_.AppID -like 'OpenAI.Codex_2p2nqsd0c76g0!*' } | ForEach-Object { $_.AppID }); ConvertTo-Json -InputObject @($ids) -Compress`;
let cache: {time:number; promise:Promise<Aumids>}|undefined;
export function parseStoreAppIds(raw:string): Aumids {
  const out:Aumids={};
  try {
    const ids:unknown=JSON.parse(raw.trim().replace(/^\uFEFF/,''));
    if(Array.isArray(ids)) for(const id of ids) for(const agent of Object.keys(families)) {
      if(typeof id==='string' && approvedWindowsAumid(agent,id)) out[agent]??=id;
    }
  } catch { /* No valid registrations. */ }
  return out;
}
export async function findPackagedApp(agent:string):Promise<string|null>{
  if(process.platform!=='win32' || !Object.hasOwn(families,agent)) return null;
  if(!cache || Date.now()-cache.time>30_000) {
    const root=process.env.SystemRoot;
    if(!root || !/^[A-Z]:[\\/]/i.test(root)) return null;
    const ps=p.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
    cache={time:Date.now(),promise:new Promise<Aumids>(res=>execFile(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',query],
      {encoding:'utf8',timeout:5000,windowsHide:true,maxBuffer:65536},(err,out)=>res(err?{}:parseStoreAppIds(out))))};
  }
  const id=(await cache.promise)[agent]; return id?storeUri(id):null;
}
export function clearStoreAppCache():void{cache=undefined;}
export async function openPackagedApp(agent:string, uri:string):Promise<{ok:boolean;error?:string}>{
  const id=uri.slice(storeUri('').length);
  if(process.platform!=='win32' || !uri.startsWith(storeUri('')) || !approvedWindowsAumid(agent,id) || !process.env.SystemRoot) return {ok:false};
  // Explorer receives a single literal shell registration; no shell text or image path.
  return new Promise(res=>{
    const child=spawn(p.join(process.env.SystemRoot!,'explorer.exe'),[storeUri(id)],{shell:false,stdio:'ignore',windowsHide:true});
    child.once('error',err=>res({ok:false,error:err.message}));
    child.once('spawn',()=>{child.unref();res({ok:true})});
  });
}
