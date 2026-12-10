const assert = require('node:assert/strict');
const {serveRepository,installNetworkMocks}=require('./rendering.e2e.cjs');
const {launchBrowser}=require('./browser.cjs');
(async()=>{
 const server=await serveRepository(); let browser; const errors=[];
 try {
  browser=await launchBrowser(); const page=await browser.newPage({viewport:{width:1920,height:1080}}); page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message)); await installNetworkMocks(page,[]);
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`); await page.waitForFunction(()=>window.DR && window.TVDR.bars().length>60);
  async function review(selector,name,cap){
   const panel=page.locator(selector); await panel.waitFor(); const tabs=panel.locator('[role=tab]:visible'); const count=await tabs.count(); const sections=[];
   for(let i=0;i<Math.max(1,count);i++){
    if(count){await tabs.nth(i).click();sections.push((await tabs.nth(i).innerText()).trim());}
    const ok=await panel.evaluate((p,max)=>{const r=p.getBoundingClientRect();return [r.width<=max+2,r.left>=-1,r.top>=-1,r.bottom<=innerHeight+1,r.right<=innerWidth+1,p.scrollWidth<=p.clientWidth+1];},cap);
    assert.ok(ok.every(Boolean),`${name} ${sections.at(-1)}: bounds ${ok}`);
   } console.log(`${name}: ${sections.join(', ')||'panel'}`);
  }
  await page.click('#btnInd');const indicators=await page.locator('#imenu button[data-t]').evaluateAll(bs=>bs.map(b=>b.dataset.t)); assert.ok(indicators.length);
  for(const [i,id] of indicators.entries()){
   if(i)await page.click('#btnInd');await page.click(`#imenu button[data-t="${id}"]`);const row=page.locator('#lg .lr').last();await row.hover();await row.locator('[data-a=s]').click();await review('#iset',id,348);await page.click('#iset [data-a=close]');
  }
  const types=await page.evaluate(()=>Object.keys(DR.toolMap));assert.ok(types.length);
  for(const type of types){
   await page.evaluate(async t=>{const {makeDrawing}=await import('/src/drawings/runtime/store.js');const def=DR.toolMap[t], bars=TVDR.bars();const n=Number.isInteger(def.points)?def.points:Math.max(4,def.minPoints||0);
    const points=Array.from({length:n},(_,i)=>{const b=bars.at(-60+i*4);return {time:b.time,price:b.close};});const d=makeDrawing(t,points);def.init?.(d,DR.mapper);DR.store.add(d);DR.ctl.selection.clear();DR.ctl.selection.add(d.id);DR.ctl.render();DR.ui.openSettings(d);},type);
   await review('.dr-set',type,348);await page.click('.dr-set [data-a=ok]');
  }
  const anchors=()=>page.evaluate(()=>DR.store.items.map(d=>[d.id,d.points]));const before=await anchors();
  for(const width of [1440,1920]){
   await page.setViewportSize({width,height:width===1920?1080:900});await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   assert.deepEqual(await anchors(),before);
   const bad=await page.evaluate(()=>DR.store.items.filter(d=>{const c=DR.ctl;c.selection.clear();c.selection.add(d.id);c.render();const group=c.groups.get(d.id);const expected=c.handlePts(d,c.ctx()).filter(Boolean), actual=[...c.handlesLayer.children];return !group?.childElementCount || actual.length!==expected.length || actual.some((el,i)=>Math.abs(el.cx.baseVal.value-expected[i].x)>.1 || Math.abs(el.cy.baseVal.value-expected[i].y)>.1 || el.r.baseVal.value!==5);}).map(d=>d.type));assert.deepEqual(bad,[],`geometry/handles at ${width}: ${bad}`);
  }
  await page.locator('#chart').dispatchEvent('dblclick',await page.locator('#chart').evaluate(el=>{const r=el.getBoundingClientRect();return {clientX:r.x+240,clientY:r.y+100};}));await review('#pop','chart',560);await page.keyboard.press('Escape');await page.click('#btnAlert');await review('#alertPanel','alert manager',430);await page.click('.al-create-quick');await review('.al-create-dialog','alert editor',560);
  assert.deepEqual(errors,[]); console.log(`PASS: ${indicators.length} indicators, ${types.length} drawing types, chart and alert surfaces`);
 } finally {await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
