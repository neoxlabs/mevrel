// Hermetic renderer smoke test: actual React command hook/registry, a real Chromium
// capture/bubble path, no backend, workspace files, or user browser profile.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const {outputFiles} = await build({
  stdin: {resolveDir:root, loader:'tsx', contents:`
import React, {useRef, useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {ServiceContainer,CommandRegistry,MessageBus,FocusService,COMMAND_REGISTRY,FOCUS_SERVICE} from './apps/desktop/src/ide/index.ts';
import {ServiceContainerProvider} from './apps/desktop/src/ui/renderer/platform/ServiceContainerContext';
import {useCommandShortcut} from './apps/desktop/src/ui/renderer/platform/useCommand';
import {getShellKeyboardAction} from './apps/desktop/src/ui/renderer/utils/keymap';
const c=new ServiceContainer();
c.register(COMMAND_REGISTRY,()=>new CommandRegistry(c));c.register(FOCUS_SERVICE,()=>new FocusService({bus:new MessageBus()}));
window.log=[];
function Tree({id}) {
 const root=useRef(null), opts={root,scope:'fileTree',registerCommand:id==='one'};
 useCommandShortcut('file.newFile',()=>window.log.push(id+':new'),opts);
 useCommandShortcut('file.rename',()=>window.log.push(id+':rename'),opts);
 return <div id={id} ref={root} tabIndex={0}><input aria-label={'rename-'+id} /></div>;
}
function App(){
 useEffect(()=>{const fn=(e)=>{const a=getShellKeyboardAction(e);if(a){e.preventDefault();window.log.push('shell:'+a)}};
 window.addEventListener('keydown',fn);window.triggerMenu=()=>c.get(COMMAND_REGISTRY).execute('file.rename');
 window.ready=true;return ()=>window.removeEventListener('keydown',fn)},[]);
 return <ServiceContainerProvider container={c}><Tree id="one"/><Tree id="two"/><button id="outside">outside</button></ServiceContainerProvider>;
}
createRoot(document.querySelector('#mount')).render(<App/>);`},
  bundle:true, write:false, format:'iife', jsx:'automatic', tsconfig:root+'tsconfig.ui.json', define:{'process.env.NODE_ENV':'"production"'},
});
const browser=await chromium.launch({headless:true,executablePath:process.env.NEOX_TEST_CHROME || chromium.executablePath()});
try {
  const page=await browser.newPage();
  page.on('pageerror',error=>console.error(error));
  await page.setContent('<div id="mount"></div>');
  // Simulate the Windows keymap with real DOM KeyboardEvents, independent of the host OS.
  await page.evaluate(()=>{Object.defineProperty(navigator,'platform',{value:'Win32'});Object.defineProperty(navigator,'userAgentData',{value:{platform:'Windows'}});window.neox={getKeymapBindings:async()=>({success:true,bindings:{'file.rename':'Ctrl+Left'}})}});
  await page.addScriptTag({content:outputFiles[0].text});
  await page.waitForFunction(()=>window.ready,undefined,{timeout:5000});
  // Use the same persisted legacy binding path as Settings → Keyboard Shortcuts.
  const press=async(selector,keys)=>{await page.locator(selector).focus();await page.keyboard.press(keys)};
  await press('#one','Control+Alt+n');await press('#two','Control+Alt+n');
  await press('#two','Control+ArrowLeft');
  await press('#two input','Control+ArrowLeft');await press('#two input','Control+a');
  await press('#outside','Control+Alt+n');await press('#outside','Control+n');
  await page.evaluate(()=>window.triggerMenu());
  const log=await page.evaluate(()=>window.log);
  assert.deepEqual(log,['one:new','two:new','two:rename','shell:newSession','one:rename']);
  console.log('PASS: file-tree vs shell, secondary root, inline text input, and menu ownership');
} finally {await browser.close()}
