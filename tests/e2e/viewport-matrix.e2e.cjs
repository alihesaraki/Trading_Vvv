// Run with the same Playwright/Chromium environment as rendering.e2e.cjs.
const assert = require('node:assert/strict');
const {serveRepository, installNetworkMocks} = require('./rendering.e2e.cjs');
const {launchBrowser} = require('./browser.cjs');
const sizes = [[360,800],[390,844],[412,915],[440,956],[480,960],[744,1133],[768,1024],[834,1194],[1032,1376],[1280,800],[1440,900],[1920,1080]];
(async () => {
 const server = await serveRepository(); let browser;
 try {
  browser = await launchBrowser();
  for (const [width,height] of sizes) {
   const context = await browser.newContext({viewport:{width,height},hasTouch:width<=1032});
   try {
    const page = await context.newPage(); await installNetworkMocks(page,[]);
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.waitForFunction(()=>window.TVDR?.bars().length && document.querySelector('#chart canvas'));
    const result = await page.evaluate(()=>{
     const box = document.querySelector('#chart').getBoundingClientRect();
     return {overflow:document.documentElement.scrollWidth-innerWidth, chart:box.width>0 && box.height>0 && box.x>=-1 && box.right<=innerWidth+1, mobile:getComputedStyle(document.querySelector('#mnav')).display!=='none'};
    });
    assert.deepEqual(result,{overflow:0,chart:true,mobile:width<744},`${width}x${height}: ${JSON.stringify(result)}`);
    await page.click('#btnInd');
    await page.click('#imenu button[data-t="ema"]');
    const row=page.locator('#lg .lr').filter({hasText:/EMA/i}).first();
    await row.hover(); const gear=row.locator('[data-a="s"]'); await gear.click();
    const panel=page.locator('#iset'); await panel.waitFor();
    const bounds=await panel.boundingBox();
    assert.ok(bounds.x>=-1 && bounds.y>=-1 && bounds.x+bounds.width<=width+1 && bounds.y+bounds.height<=height+1,`settings outside ${width}: ${JSON.stringify(bounds)}`);
    assert.ok(await panel.locator('[data-a="close"]').evaluate(b=>b===document.activeElement));
    await panel.locator('[data-itab="inputs"]').click();
    assert.equal(await panel.locator('.num-step-btn').count(),0,'number fields have no stepper buttons');
    await page.keyboard.press('Escape'); assert.ok(await panel.isHidden());
    assert.ok(await gear.evaluate(b=>b===document.activeElement));
    console.log(`PASS ${width}x${height}: indicator dialog bounds, focus and dismissal`);
    console.log(`PASS ${width}x${height}: chart, root width, navigation mode`);
   } finally {await context.close();}
  }
 } finally {await browser?.close(); server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
