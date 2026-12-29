// Real shell, panel store and Settings navigation hook, offline in Chromium.
// Stub the chrome/contents, not the pane lifecycle, styles, hit testing, or timers.
// node scripts/e2e/desktop/test-settings-surface-transition.mjs
import assert from 'node:assert/strict';
import { verifyPaneGeometry } from './lib/workspace-pane-geometry.mjs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const dir = 'apps/desktop/src/ui/renderer/';
const entry = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { NeoxShell } from './${dir}modules/shell/NeoxShell';
import { setPanelLayout, setActiveTab, getActivePanelTab } from './${dir}state/panelLayoutStore';
import { useSettingsPageNav } from './${dir}app/useSettingsPageNav';
function Workspace() {
  const [route, setRoute] = useState('chat');
  const [collapsed, setCollapsed] = useState(false);
  const [style, setStyle] = useState(undefined), [sideClosed,setSideClosed] = useState(false);
  window.setWorkspaceLayout = setStyle; window.setSideClosed = setSideClosed;
  const open = useSettingsPageNav(setRoute);
  window.selectLayout = (layout) => { setPanelLayout(layout); setActiveTab('surface'); };
  window.getTab = getActivePanelTab;
  window.collapse = setCollapsed;
  return <NeoxShell activeNav="agent" onChangeNav={()=>{}} rightPanelCollapsed={collapsed}
    workspaceLayout={style} sidebarCollapsed={sideClosed} fullPage={route==='settings'} layoutInstant onOpenSettings={open}
    rightPanel={<div className="neox-shell__right-stack"><div className="neox-shell__right-mode-pane">
      <textarea id="surface-draft" defaultValue="unsaved" /></div></div>}>
    <div className="neox-shell__tab-stack"><div className="neox-shell__tab-pane">
      {route==='settings' ? <button id="back" onClick={()=>setRoute('chat')}>Back</button> : 'Chat'}
    </div></div>
  </NeoxShell>;
}
createRoot(document.getElementById('app')).render(<Workspace/>);
`;
const bundle = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'tsx' },
  bundle: true, write: false, minify: true, loader: {'.css':'empty','.webp':'empty','.svg':'empty','.png':'empty'}, logOverride:{'empty-import-meta':'silent'},
  define: {'process.env.NODE_ENV':'"production"'},
  plugins: [{ name: 'offline-leaves', setup(b) {
    b.onResolve({filter:/^\.\/(TopBar|IconRail|Sidebar|TaskDetailPopover)$/}, a =>
      a.importer.endsWith('/NeoxShell.tsx') ? { path:a.path.slice(2), namespace:'leaf' } : undefined);
    b.onLoad({filter:/.*/, namespace:'leaf'}, a => ({
      contents: a.path==='IconRail' ? `import React from 'react'; export default ({onOpenSettings})=><nav className="neox-shell__rail"><button id="settings" onClick={()=>onOpenSettings()}>Settings</button></nav>`
        : a.path==='Sidebar' ? `import React from 'react'; export default ({motion})=><aside className="neox-sidebar neox-shell__sidebar" data-motion={motion}/>`
        : 'export default ()=>null', loader:'tsx', resolveDir:repo,
    }));
  }}],
});
const browser = await chromium.launch(process.env.NEOX_TEST_CHROME
  ? {executablePath:process.env.NEOX_TEST_CHROME} : {channel:'chrome'});
try {
  const page = await browser.newPage({viewport:{width:1360,height:820}, reducedMotion:'no-preference'});
  const errors=[]; page.on('pageerror', e=>errors.push(e.message));
  await page.route('**/*', route=>route.fulfill({contentType:'text/html',body:
    '<html data-platform="win32" data-glass-off><style>body{margin:0}:root{--neox-rail-width:56px;--neox-sidebar-width:268px}</style><div id="app"></div></html>'}));
  await page.goto('http://neox-fixture.test/');
  await page.context().setOffline(true);
  const css = await build({absWorkingDir:repo, write:false, bundle:true, logLevel:'silent',
    stdin:{loader:'css',resolveDir:repo+dir,contents:
      '@import "./App.css"; @import "./modules/shell/clay-studio.css"; @import "./modules/shell/sidebar-rail.css";'},
    plugins:[{name:'offline-assets',setup(b){b.onResolve({filter:/.*/},a=>a.kind==='url-token'?{path:a.path,external:true}:undefined)}}]});
  await page.addStyleTag({content:css.outputFiles[0].text});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.waitForSelector('#settings');
  for(const layout of ['split','swap','tabs','float']) {
    await page.evaluate(mode=>window.selectLayout(mode),layout);
    await page.waitForFunction(mode=>document.querySelector('.neox-shell')?.dataset.panelLayout===mode,layout);
    const initial=await page.locator('.neox-shell__right').boundingBox();
    assert.ok(initial?.width>200,layout+' Surface starts open');
    const frames=await page.evaluate(async()=>{
      const shell=document.querySelector('.neox-shell'), right=shell.querySelector('.neox-shell__right');
      const main=shell.querySelector('.neox-shell__main'), draft=document.getElementById('surface-draft');
      window.oldDraft=draft; draft.value='not yet saved';
      const start=performance.now(), frames=[];
      document.getElementById('settings').click();
      do {
        await new Promise(requestAnimationFrame);
        if (!shell.classList.contains('is-fullpage')) continue;
        frames.push({full:main.getBoundingClientRect().width >= innerWidth-2, width:right.getBoundingClientRect().width,
          hit:!!document.elementFromPoint(innerWidth-60,270)?.closest('.neox-shell__right'), inert:right.inert,
          hasSurface:shell.classList.contains('has-surface'), splitters:!!shell.querySelector('.neox-shell__resizer'),
          renderedTab:shell.dataset.panelTab, storedTab:window.getTab()});
      } while (performance.now()-start<350);
      return frames;
    });
    assert.ok(frames.length,layout+' rendered Settings');
    for(const f of frames) {
      assert.ok(f.full && f.width===0 && !f.hit && f.inert && !f.hasSurface && !f.splitters,layout+' transitional frame: '+JSON.stringify(f));
      if(layout==='tabs') assert.ok(f.renderedTab==='timeline' && f.storedTab==='surface');
    }
    await page.locator('#back').click();
    const restored=await page.locator('.neox-shell__right').boundingBox();
    assert.ok(restored && Math.abs(restored.width-initial.width)<=1,layout+' same pane width on Back');
    assert.ok(await page.evaluate(()=>window.oldDraft===document.getElementById('surface-draft') && window.oldDraft.value==='not yet saved'));
    console.log(layout+': '+frames.length+' Settings frames full-width; old pane hidden and draft restored');
  }
  await page.evaluate(()=>{window.selectLayout('split');window.collapse(true)});
  await page.waitForFunction(()=>document.querySelector('.neox-shell__right').dataset.motion==='closed');
  await page.locator('#settings').click(); await page.locator('#back').click();
  assert.equal(await page.locator('.neox-shell.has-surface').count(),0,'previously collapsed remains collapsed');
  await verifyPaneGeometry(page);
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
