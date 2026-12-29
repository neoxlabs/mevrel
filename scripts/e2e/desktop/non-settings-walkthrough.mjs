// Local only: ephemeral Chromium, real Vite renderer, offline IPC. Never connects to a user's browser/profile.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../../packages/core/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const base = new URL(process.env.E2E_VITE_URL || 'http://127.0.0.1:5291');
if (!['localhost','127.0.0.1'].includes(base.hostname)) throw Error('Local Vite only');
const browser = await chromium.launch({headless:true, args:['--disable-background-networking','--disable-component-update','--disable-sync']});
const page = await browser.newPage({viewport:{width:1400,height:900},locale:'zh-CN'});
page.setDefaultTimeout(3500);page.setDefaultNavigationTimeout(45000);
const errors=[]; page.on('pageerror', e=>errors.push(e.message)); page.on('console', e=>{if(e.type()==='error') errors.push(e.text().slice(0,190))});
await page.route('**/*', r => new URL(r.request().url()).origin === base.origin ? r.continue() : r.abort());
await page.addInitScript(({seedWork})=>{
  localStorage.setItem('neox-tour-shell-v1-done','1'); localStorage.setItem('neox-language','zh');
  const auditProjects=Array.from({length:8},(_,i)=>({dir:'/virtual/work/project-'+i,name:'QA项目'+i,icon:'cup',pinned:i===0,archived:false,createdAt:1}));
  const ws={path:'/virtual/ux-audit',name:'UX Audit',status:'idle',roots:['/virtual/ux-audit']};
  const workSessions=seedWork?[{id:'fixture-work',name:'Fixture task',agentMode:'work',workspacePath:'/virtual/work',taskDir:'/virtual/work/project-0/task',createdAt:1,updatedAt:1,messages:[]}]:[];
  const prov={id:'audit',name:'Offline Fixture',apiKey:'not-a-real-key',models:[{name:'fixture-chat'}],protocol:'openai'};
  const data = {
    librarySessionOutputs:{items:Array.from({length:60},(_,i)=>({name:'fixture-'+i+'.txt',ext:'txt',path:'/virtual/out/'+i+'.txt',size:8,ts:1,mtime:1}))},libraryList:{files:[]},pilotAvailable:true,automationsList:[],workProjectList:{ok:true,projects:auditProjects},knowledgeListDocs:{ok:true,documents:[]},knowledgeListCards:{ok:true,cards:[]},
    pluginList:{plugins:[]},pluginMarketplaceList:{plugins:[]},gitStatus:{root:ws.path,branch:'main',files:[],ahead:0,behind:0},
    runConfigLoad:{configurations:[],selectedId:null,$schema:1},getAppInfo:{name:'Neox QA',version:'0.0.0',platform:'darwin',language:'zh-CN'},platform:'darwin',
    getLastState:{onboardingCompleted:true,lastWorkspace:ws.path,workspaces:[ws]},setWorkspace:ws,getWorkspace:ws,getWorkspaceRoots:[ws.path],
    getProviders:[prov],getAvailableModels:[{id:'audit:fixture-chat',name:'fixture-chat',providerId:'audit',provider:'Fixture',protocol:'openai',maxTokens:8192}],
    uiStateGet:{value:null},getSessions:workSessions,getSessionsLite:workSessions,skillsList:[],mcpList:[],getSettings:{},getExperimentalConfig:{},getUserPreferences:{},getEnabledTools:{},
  };
  const store=new Map();
  window.__auditCreates=0;
  const sid='offline-qa';

  window.neox=new Proxy({
    platform:'darwin',agentModeSetDefault:async()=>true,agentModeEnsureHome:async m=>({path:'/virtual/'+m}),
    setWorkspace:async path=>({...ws,path,name:path.split('/').pop(),roots:[path]}),
    createSession:async(path,model,opts)=>{window.__auditCreates++;return {id:sid,name:'Offline session',modelId:model,workspacePath:path,messages:[],createdAt:Date.now(),updatedAt:Date.now(),...opts}},
    uiStateGet:async k=>({value:store.get(k)??null}),uiStateSet:async(k,v)=>{store.set(k,v);return {success:true}},
  },{get(o,k){
    if(k in o)return o[k]; if(typeof k!=='string')return undefined;
    if(k in data)return async()=>data[k];
    if(/^on[A-Z]/.test(k))return ()=>()=>{};
    if(/^(get|list|load|read|search|check|fetch|refresh|init|pick|write|save|set|ensure|open|log|watch|start|stop|update|experimental|uiState|workspace)/.test(k))return async()=>[];
    return undefined;
  }});
},{seedWork:process.env.E2E_AUDIT_GROUP==='projects'});
const dump=async()=>({body:(await page.locator('body').innerText()).slice(0,950),buttons:await page.locator('button:visible,[role=button]:visible').evaluateAll(xs=>xs.map(b=>[(b.getAttribute('aria-label')||b.getAttribute('title')||b.innerText||'').trim().slice(0,60),String(b.className).slice(0,44)])),errors:[...new Set(errors)].slice(-9)});
const button=s=>page.locator('button:visible').filter({hasText:s}).first();
const byLabel=s=>page.locator('button:visible').filter({}).and(page.locator('[aria-label="'+s+'"],[title="'+s+'"]')).first();
const rows=[];
const snapshot=async(label)=>{
  await page.waitForTimeout(250);
  const d=await dump();
  const row={label,body:d.body,buttons:d.buttons.map(b=>b[0]).slice(-26),errors:[...new Set(errors.splice(0))].slice(-6),created:await page.evaluate(()=>window.__auditCreates)};
  rows.push(row);console.log(JSON.stringify(row));
};
const fresh=async()=>{await page.goto(base.href,{waitUntil:'domcontentloaded'});await page.locator('.neox-mode-pick__btn').waitFor({timeout:18000});await page.waitForTimeout(150)};
const click=locator=>locator.click({timeout:6500});
const run=async(label,fn)=>{try{await fn();await snapshot(label)}catch(e){console.log(JSON.stringify({label,blocked:String(e.message).split('\n')[0],body:(await page.locator('body').innerText()).slice(-200)}))}};
const menu=()=>click(byLabel('更多'));
const chooseMore=async s=>{await menu();await click(page.locator('.neox-rail-more__go:visible').filter({hasText:s}).first());};
const home=async()=>{await fresh();};
const surface=()=>click(byLabel('开关右栏'));
const modes=()=>click(page.locator('.neox-mode-pick__btn'));
const mode=async name=>{await modes();await click(page.getByRole('menuitemradio').filter({has:page.locator('img[alt*="'+name+'"]')}).first());await page.waitForTimeout(550);};
try {
  const phase=process.env.E2E_AUDIT_GROUP||'all';
  if (phase==='projects') {
    await home(); await mode('Work');
    const notice=button(/^知道了$/); if(await notice.count()) await click(notice);
    await run('Work 项目选择器（有任务）',async()=>{await click(byLabel('按项目看'));});
    await run('Work 全部项目',async()=>{await click(page.locator('.wp-foot__all:visible').first());await page.getByText('QA项目0',{exact:true}).first().waitFor()});
    await run('Work 项目详情',async()=>{await click(page.getByText('QA项目0',{exact:true}).first())});
  }
  if (phase==='knowledge') {
    await home(); await click(byLabel('知识库')); const dismiss=button(/^知道了$/);
    if(await dismiss.count())await click(dismiss);await page.getByText('暂无知识条目',{exact:true}).waitFor(); await snapshot('知识库（有效空清单）');
  }
  if (phase==='shelf') {
    await home();
    const opener=page.locator('.atl-shelf-btn:visible').first();
    const box=page.locator('.neox-shelf__back:visible');
    const draft=page.locator('.atl-composer__input:visible').first();
    await draft.fill('unsent fixture draft'); await click(opener);
    await box.waitFor(); assert.equal((await box.innerText()).trim(),'返回任务');
    await page.waitForFunction(()=>document.activeElement?.matches('.neox-shelf__back'));
    await page.locator('#shelf-search').fill('unmatched'); await page.keyboard.press('Escape');
    assert.equal(await page.locator('#shelf-search').inputValue(),''); assert.ok(await box.isVisible());
    await page.locator('.neox-shelf').evaluate(el=>{el.scrollTop=el.scrollHeight});
    const before=await box.boundingBox(); assert.ok(before && before.y>=0 && before.y<500);
    await page.setViewportSize({width:760,height:680}); await box.waitFor();
    const small=await box.boundingBox(); assert.ok(small && small.width>=44 && small.y>=0 && small.x+small.width<=760);
    await click(box);await page.waitForFunction(()=>document.activeElement?.matches('.atl-shelf-btn'));
    assert.equal(await draft.inputValue().catch(()=>draft.innerText()),'unsent fixture draft');
    await page.setViewportSize({width:1400,height:900}); await mode('Work');
    const notice=button(/^知道了$/); if(await notice.count()) await click(notice);
    await click(byLabel('图片')); const prompt=page.locator('.imgchat__composer .atl-composer__input:visible').first();
    await prompt.fill('unsent image prompt'); await chooseMore('成品架');
    await box.waitFor(); assert.equal((await box.innerText()).trim(),'返回图片');
    await page.keyboard.press('Escape'); await prompt.waitFor(); assert.equal(await prompt.inputValue().catch(()=>prompt.innerText()),'unsent image prompt');
    await page.waitForFunction(()=>document.activeElement?.matches('.neox-rail__more'));
    assert.equal(await page.evaluate(()=>window.__auditCreates),0);
    console.log('PASS Shelf: task + image drafts preserved; search Escape clears first; mouse/keyboard return to origin and restore focus; compact and scrolled Back remains visible.');
  }
  if (phase==='keyboard') {
    await home();await menu();
    const focusIn=async css=>await page.waitForFunction(s=>document.activeElement.matches(s),css,{timeout:3000});
    await focusIn('.neox-rail-more__go'); const first=await page.locator(':focus').innerText();
    await page.keyboard.press('ArrowDown'); await focusIn('.neox-rail-more__go'); assert.notEqual(await page.locator(':focus').innerText(),first);
    await page.keyboard.press('ArrowRight'); await focusIn('.neox-rail-more__pin');
    await page.keyboard.press('Escape'); await focusIn('.neox-rail__more');
    await page.keyboard.press('Enter'); await focusIn('.neox-rail-more__go'); await page.keyboard.press('Enter');
    await page.waitForFunction(()=>!document.querySelector('.neox-rail-more') && document.body.innerText.includes('技能'));
    console.log('PASS More opens with an actionable item focused; arrows move between tools/pins; Escape restores trigger; Enter activates the tool.');
  }
  if (phase==='verify') {
    await home();
    for(const [tag,accessible] of [['文件','文件'],['Git','Git']]){
      await click(byLabel(tag));
      const tab=page.getByRole('tab',{name:accessible,exact:true,selected:true}).first();
      await tab.waitFor({timeout:6500});
      // The app used to show the workspace tab, then close the dock after a 700ms empty check.
      await page.waitForTimeout(1100);
      const dock=page.locator('.neox-shell__right--surface-slot');
      assert.equal(await dock.getAttribute('data-motion'),'open',accessible+' stay open after stale/empty check');
      assert.ok(await tab.isVisible());
      assert.equal(await page.evaluate(()=>window.__auditCreates),0);
    }
    await click(byLabel('主页')); await click(page.locator('.sfc-lp__card:visible').filter({hasText:/全部插件/}).first());
    await page.getByRole('tab',{name:/插件/,selected:true}).first().waitFor({timeout:6500});
    assert.equal(await page.evaluate(()=>window.__auditCreates),0);
    console.log('PASS File/Git rail → requested tabs; Surface Home → All plugins → plugin tab; zero conversations created.');
  }
  if (['all','nav'].includes(phase)){
    await home();await snapshot('Code 首页');
    for(const label of ['文件','Git','知识库','图片','插件','定时任务','通知','搜索会话 (⌘F)','新建或打开项目','成品架 — 所有任务做出来的东西']){
      await run('Code 点击 '+label,async()=>{await home();await click(byLabel(label).or(button(new RegExp('^'+label+'$'))).first());if(label==='文件'||label==='Git')await page.locator('.sfc-chrome__tab').first().waitFor({timeout:2800})});
    }
    await home();await run('更多键盘操作',async()=>{await menu();await page.keyboard.press('ArrowDown');const first=await page.evaluate(()=>document.activeElement?.getAttribute('class'));await page.keyboard.press('Tab');const tab=await page.evaluate(()=>[document.activeElement?.getAttribute('class'),document.activeElement?.getAttribute('aria-label')]);console.log(JSON.stringify({focusAfterDown:first,focusAfterTab:tab}));});
    for(const label of ['技能','MCP','团队'])await run('更多 → '+label,async()=>{await home();await chooseMore(label)});
  }
  if(['all','modes'].includes(phase)){
    await home();await run('Work 模式',()=>mode('Work'));
    await run('Work 项目入口（无任务）',async()=>{await page.waitForTimeout(150);console.log(JSON.stringify({emptyWorkProjectPickerVisible:await byLabel('按项目看').count()}))});
    await home();await run('Pilot 模式',()=>mode('Pilot'));
    await home();await run('模式菜单全部入口',modes);
  }
  if(['all','surface'].includes(phase)){
    await home();await run('Surface 启动台',surface);
    for(const name of ['文件','Git','浏览器','终端','服务','表格','Word','PDF','方案','清单','成员','Agent Hub','全部插件']){
      await run('Surface → '+name,async()=>{await home();await surface(); await click(page.locator('.sfc-lp__card:visible').filter({hasText:new RegExp('^'+name+'$')}).first());await page.waitForTimeout(300)});
    }
  }
} finally { await browser.close(); }
