// Real Pet and Notifications tabs with an isolated Settings context. No app IPC/accounts.
// node scripts/e2e/desktop/test-settings-density.mjs
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const repo=fileURLToPath(new URL('../../../',import.meta.url)), ui=repo+'apps/desktop/src/ui/renderer';
const entry=`
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import NotifyTab from './pages/settings/tabs/NotifyTab';
import PetTab from './pages/settings/tabs/PetTab';
import {SettingsContext} from './pages/settings/SettingsContext';
import {setGlobalLanguage} from './hooks/useI18n';
setGlobalLanguage('en');localStorage.setItem('neox.settings.level','advanced');
window.neox={listAvailableSounds:async()=>[],setAgentRuntimeConfig:async()=>{}};
function Settings(){
 const [tab,setTab]=useState('notify'),[runtime,setRuntime]=useState({osNotifications:{enabled:true}});
 return <SettingsContext.Provider value={{language:'en',agentRuntime:runtime,setAgentRuntime:setRuntime}}>
 <div className="neox-shell is-fullpage is-layout-instant" style={{"--neox-rail-width":"0px","--neox-sidebar-width":"0px","--neox-rightpanel-width":"0px"}}><div className="neox-shell__glass-card"><main className="neox-shell__main"><div className="neox-shell__tab-stack"><div className="neox-shell__tab-pane"><div className="neox-shell__page"><div className="neox-embedded-settings">
 <div className="settings-page is-embedded has-nav"><div className="settings-layout"><aside className="settings-sidebar"><button onClick={()=>setTab('notify')}>Notifications</button><button onClick={()=>setTab('pet')}>Pet</button></aside>
 <main className="settings-main"><div className="settings-tab-anim" data-tab={tab}>{tab==='notify'?<NotifyTab/>:<PetTab/>}</div></main></div></div></div></div></div></div></main></div></div>
 </SettingsContext.Provider>;
}
createRoot(document.querySelector('#app')).render(<Settings/>);
`;
const js=await build({absWorkingDir:repo, stdin:{contents:entry,resolveDir:ui,loader:'tsx'},bundle:true,
  write:false,minify:true,logLevel:'silent',define:{'process.env.NODE_ENV':'"production"','import.meta.env.BASE_URL':'"/"','import.meta.env':'{}'},
  loader:{'.css':'empty','.svg':'empty','.webp':'empty','.png':'empty','.glb':'empty','.jpg':'empty'}});
const css=await build({absWorkingDir:repo,write:false,bundle:true,minify:true,logLevel:'silent',
  stdin:{loader:'css',resolveDir:ui,contents:[
    './App.css','./modules/shell/clay-studio.css','./modules/shell/type-system.css',
    './pages/settings/tabs/NotifyTab.clay.css','./pages/settings/tabs/PetTab.css','./pages/settings/tabs/PetTab.clay.css',
  ].map(path=>'@import "'+path+'";').join('\n')},
  plugins:[{name:'offline-assets',setup(b){b.onResolve({filter:/.*/},a=>a.kind==='url-token'?{path:a.path,external:true}:undefined)}}]});
const browser=await chromium.launch(process.env.NEOX_TEST_CHROME?{executablePath:process.env.NEOX_TEST_CHROME}:{channel:'chrome'});
try {
  const page=await browser.newPage({viewport:{width:1320,height:820},reducedMotion:'reduce'});
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});page.setDefaultTimeout(4500);
  await page.route('**/*',r=>r.request().resourceType()==='document'?r.fulfill({contentType:'text/html',body:
    '<html data-platform="darwin" data-theme-pack="anye" data-theme-skin="obsidian" data-theme="dark" data-glass-tint="gold" data-glass-off><div id="app"></div></html>'}):r.abort());
  await page.goto('http://neox-fixture.test/');await page.context().setOffline(true);
  await page.addStyleTag({content:css.outputFiles[0].text});await page.addScriptTag({content:js.outputFiles[0].text});
  for (const [skin,theme,pack] of [['obsidian','dark','anye'],['frost','light','chenguang'],['clay','light','nuanyang']]){
    await page.evaluate(([s,t,p])=>Object.assign(document.documentElement.dataset,{themeSkin:s,theme:t,themePack:p}),[skin,theme,pack]);
    await page.getByRole('button',{name:'Notifications',exact:true}).click();
    const main=page.locator('.settings-main');await main.locator('.nt3').waitFor();
    // A collapsed workspace used to add a 10px card gutter to the full-page
    // settings stack. Verify both ends of the page, not just its outer shell.
    for (const collapsed of [false,true]) for (const layout of ['edge','cards']) {
      const edge=await page.evaluate(([collapsed,layout])=>{
        const shell=document.querySelector('.neox-shell');
        shell.classList.toggle('is-sidebar-collapsed',collapsed);shell.dataset.workspaceLayout=layout;
        const stack=shell.querySelector('.neox-shell__tab-stack'),side=shell.querySelector('.settings-sidebar');
        const pane=shell.querySelector('.settings-main'),s=side.getBoundingClientRect(),m=pane.getBoundingClientRect();
        return {stack:stack.getBoundingClientRect().left,side:s.left,top:s.top,bottom:s.bottom,
          flush:s.right===m.left && m.right===innerWidth && s.bottom===innerHeight,
          hit:[1,innerHeight/2,innerHeight-2].every(y=>side.contains(document.elementFromPoint(1,y)))};
      },[collapsed,layout]);
      assert.deepEqual(edge,{stack:0,side:0,top:0,bottom:820,flush:true,hit:true},
        skin+'/'+layout+' collapsed='+collapsed+': sidebar should occupy the left edge top to bottom');
    }
    const measurements=await main.evaluate(el=>{
      const css=getComputedStyle(el), groups=[...el.querySelectorAll('.nx-section')];
      return {margin:css.margin,radius:css.borderRadius,shadow:css.boxShadow,outerShadow:getComputedStyle(el.closest('.neox-shell__tab-stack')).boxShadow,fill:css.backgroundColor,
        heights:[...el.querySelectorAll('.nx-row')].map(e=>e.getBoundingClientRect().height),
        space:groups[1].getBoundingClientRect().top-groups[0].getBoundingClientRect().bottom};
    });
    assert.equal(measurements.radius,'0px');assert.equal(measurements.shadow,'none');assert.equal(measurements.outerShadow,'none');assert.equal(measurements.margin,'0px');
    assert.notEqual(measurements.fill,'rgba(0, 0, 0, 0)');assert.ok(measurements.space>=12 && measurements.space<=18,JSON.stringify(measurements));
    assert.ok(measurements.heights.every(h=>h>=44 && h<=56),JSON.stringify(measurements));
    const quiet=main.getByRole('switch',{name:'Quiet hours',exact:true});if(await quiet.getAttribute('aria-checked')==='false')await quiet.click();
    await main.getByRole('group',{name:'Start',exact:true}).waitFor();await main.getByRole('group',{name:'End',exact:true}).waitFor();
    console.log(skin+' real notification row heights '+measurements.heights.map(Math.round).join(', ')+'; section gap '+measurements.space+'px; no page slab.');
    await page.getByRole('button',{name:'Pet',exact:true}).click();
    const group=main.getByRole('radiogroup',{name:'Choose a pet'});await group.waitFor();
    assert.equal(await group.getByRole('radio').count(),4);
    const checkFit=async(count)=>{
      const box=await group.evaluate(el=>{
        const r=el.getBoundingClientRect(),parent=el.parentElement.getBoundingClientRect(),last=el.lastElementChild.getBoundingClientRect();
        return {columns:getComputedStyle(el).gridTemplateColumns.split(' ').length,empty:r.right-last.right,parentGap:parent.right-r.right,outer:parent.width};
      });
      assert.equal(box.columns,count);assert.ok(Math.abs(box.empty)<1 && Math.abs(box.parentGap-15)<1,JSON.stringify(box));
      return box.outer;
    };
    assert.equal(await checkFit(4),716);
    await group.getByRole('radio',{name:/Corgi/}).click();assert.equal(await group.getByRole('radio',{name:/Corgi/}).getAttribute('aria-checked'),'true');
    await group.getByRole('radio',{name:/Off/}).click();
    await page.evaluate(()=>window.__NEOX_LITE__=true);
    await page.getByRole('button',{name:'Notifications',exact:true}).click();await page.getByRole('button',{name:'Pet',exact:true}).click();
    assert.equal(await group.getByRole('radio').count(),3);assert.equal(await checkFit(3),542);
    await page.evaluate(()=>window.__NEOX_LITE__=false);
  }
  for(const width of [900,730]){
    await page.setViewportSize({width,height:780});await page.getByRole('button',{name:'Notifications',exact:true}).click();
    await page.getByRole('group',{name:'Start',exact:true}).waitFor();
    const visible=await page.locator('.nt3 .nx-row__control').evaluateAll(es=>es.every(e=>e.getBoundingClientRect().right<=e.closest('.nx-card').getBoundingClientRect().right+1));
    assert.ok(visible,'visible notification controls at '+width);
    await page.getByRole('button',{name:'Pet',exact:true}).click();
    const fit=await page.getByRole('radiogroup').evaluate(el=>({inBounds:el.scrollWidth<=el.clientWidth+1,cols:getComputedStyle(el).gridTemplateColumns.split(' ').length,width:el.clientWidth}));
    assert.ok(fit.inBounds);if(fit.width>=290 && fit.width<=589)assert.equal(fit.cols,2,'balanced 2 × 2 at '+width);
  }
  assert.deepEqual(errors,[]);console.log('PASS: full/Lite and selected pet intact; narrow widths keep controls in bounds.');
} finally{await browser.close()}
