import assert from 'node:assert/strict';

export async function verifyPaneGeometry(page) {
  const select = async (panel, appearance) => {
    await page.evaluate(([p,a]) => { window.selectLayout(p); window.setWorkspaceLayout(a); }, [panel,appearance]);
    await page.waitForFunction(([p,a]) => {
      const d=document.querySelector('.neox-shell').dataset;
      return d.panelLayout===p && d.workspaceLayout===a;
    }, [panel,appearance]);
    // The ordinary "opening" transition is intentionally untouched by Settings. Its JS
    // timer can finish before the compositor's last pixel of translation.
    await page.waitForFunction(() => {
      const board = document.querySelector('.neox-shell__right[data-motion="open"] > .neox-shell__right-stack');
      if (!board) return false;
      const css = getComputedStyle(board);
      return css.opacity === '1' && (css.transform === 'none' || new DOMMatrixReadOnly(css.transform).isIdentity);
    });
  };
  const read = () => page.evaluate(() => {
    const box = el => {
      const r=el.getBoundingClientRect(), s=getComputedStyle(el);
      return {x:r.x, right:r.right, y:r.y, bottom:r.bottom, w:r.width, radius:s.borderTopLeftRadius,
        border:s.borderLeftWidth, bg:s.backgroundColor, bgClip:s.backgroundClip, clip:s.clipPath, shadow:s.boxShadow};
    };
    return [...document.querySelectorAll('.neox-shell__main,.neox-shell__right--surface-slot')].map(el=>{
      const board=el.querySelector(':scope > :is(.neox-shell__tab-stack,.neox-shell__right-stack)');
      const seam=getComputedStyle(el,'::after');
      return {outer:box(el),board:box(board), content:box(board.firstElementChild),
        seam:seam.content, seamW:seam.width, seamTop:seam.top, seamPointer:seam.pointerEvents};
    });
  });
  await page.evaluate(()=>window.collapse(false));
  await page.waitForFunction(()=>document.querySelector('.neox-shell__right').dataset.motion==='open');
  assert.equal(await page.locator('.neox-shell').getAttribute('data-workspace-layout'),'edge','default');
  for (const [skin,theme,pack] of [['obsidian','dark','anye'],['frost','light','chenguang'],['clay','light','nuanyang']]) {
    await page.evaluate(([s,t,p])=>{
      Object.assign(document.documentElement.dataset,{themeSkin:s,theme:t,themePack:p,glassTint:'gold'});
    },[skin,theme,pack]);
    for(const layout of ['split','swap']) {
      await select(layout,'cards');
      const cards=await read();
      for(const p of cards) {
        assert.equal(p.board.y,8,skin+': original card top');
        assert.equal(p.board.bottom,810,skin+': original card bottom');
        assert.equal(p.board.radius,'10px');
        assert.equal(p.board.border,'1px'); assert.equal(p.board.clip,'none');
        assert.equal(p.board.shadow,'none'); assert.equal(p.seam,'none','no second card outline');
      }
      await select(layout,'edge');
      const edge=await read();
      assert.equal(await page.locator('.neox-shell__sidebar').evaluate(el=>getComputedStyle(el).borderRightWidth),'0px','no leaked canvas at sidebar seam');
      for(const [i,p] of edge.entries()) {
        assert.equal(p.board.bg,cards[i].board.bg,'theme material unchanged');
        assert.equal(p.board.y,0); assert.equal(p.board.bottom,820);
        assert.equal(p.board.y,p.outer.y); assert.equal(p.board.right,p.outer.right);
        assert.equal(p.content.y,8,'preserve titlebar/caption alignment');
        assert.equal(p.seamW,'1px'); assert.equal(p.seamPointer,'none');
        assert.equal(p.board.shadow,'none'); assert.equal(p.board.radius,'0px');
        assert.equal(p.outer.border,'0px',skin+': no extra legacy split border');
      }
      const [left,right]=layout==='split'?edge:[edge[1],edge[0]];
      assert.equal(left.board.right,right.board.x,'no gap between boards');
      console.log(skin+'/'+layout+': full-height distinct materials, 1px seams; cards retain margins and one rounded outline');
    }
  }
  await select('split','edge');
  const splitter=page.locator('.neox-shell__resizer--right');
  const before=await read(), box=await splitter.boundingBox();
  await page.mouse.move(box.x+box.width/2,300); await page.mouse.down();
  await page.mouse.move(box.x+box.width/2+40,300,{steps:5}); await page.mouse.up();
  assert.ok((await read())[1].board.w < before[1].board.w-24,'dock divider remains draggable');
  await page.evaluate(()=>{document.documentElement.dataset.platform='darwin';window.setSideClosed(true)});
  await page.waitForFunction(()=>document.querySelector('.neox-shell').dataset.sidebarMotion==='closed');
  const [main, surface]=await read();
  assert.equal(main.board.x,76,'Mac collapsed rail contains all native window buttons');
  assert.equal(main.content.y,8,'content remains aligned with the title bar');
  assert.equal(main.seamTop,'0px','Mac rail divider is continuous to the window top');
  assert.equal(main.board.bgClip,'border-box','Mac board keeps its material up to the window top');
  assert.equal(surface.seamTop,'0px','middle divider still runs to the top');
  await select('swap','edge');
  const swapped=await read();
  assert.equal(swapped[0].seamTop,'0px','main divider stays continuous after swap');
  assert.equal(swapped[1].seamTop,'0px','Surface divider stays continuous after swap');
  assert.equal(swapped[1].board.x,76,'swapped Surface also starts beside the icon rail');
  assert.equal(swapped[1].board.bgClip,'border-box','swapped Surface has no horizontal background cut');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('neox:open-settings')));
  await page.waitForSelector('#back');
  const settingsEdge=await read(); await page.evaluate(()=>window.setWorkspaceLayout('cards'));
  await page.waitForFunction(()=>document.querySelector('.neox-shell').dataset.workspaceLayout==='cards');
  const settingsCards=await read(); assert.deepEqual(settingsCards,settingsEdge,'no Settings geometry/material change');
  await page.locator('#back').click();
  await select('float','edge');
  const floating=(await read())[1]; assert.ok(floating.outer.y>30 && floating.outer.bottom<820,'float is still floating');
  assert.match(floating.board.clip,/round/,'floating surface keeps its own rounded frame');
  await select('tabs','edge');
  assert.equal(await page.locator('.neox-shell__resizer--right').count(),0,'no fake divider in stacked layout');
  console.log('PASS: live drag, tabbed and floating Surface, macOS collapsed sidebar caption clearance.');
}
