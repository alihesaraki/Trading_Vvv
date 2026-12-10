// Exercise the shipping bundles/CSP, not a mock renderer. All network fixtures stay local.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {readFile} = require('node:fs/promises');
const path = require('node:path');
const {launchBrowser} = require('./browser.cjs');
const {installNetworkMocks} = require('./smoke.e2e.cjs');
const root = path.resolve(__dirname, '../..');
const mime = {'.js':'application/javascript','.html':'text/html','.css':'text/css','.webp':'image/webp','.json':'application/json'};

test('shipping watchlist: density, zoom, retry, cache, and live replacement', {timeout:120000}, async t => {
  const index = JSON.parse(await readFile(path.join(root,'assets/images/logo-index.json')));
  let omitBTC = false, fail = false, requests = [], indices = 0;
  const server = createServer(async (req,res) => {
    const url = new URL(req.url,'http://localhost').pathname;
    if (!/^\/(index\.html|(?:assets|dist\/min)\/[\w./-]+)$/.test(url)) return res.writeHead(404).end();
    try {
      if (url.endsWith('logo-index.json')) {
        indices++; const data = {...index,keys:index.keys.map(k=>omitBTC && k==='BTC'?'_reserved':k)};
        return res.writeHead(200,{'Content-Type':mime['.json'],'Cache-Control':'no-cache'}).end(JSON.stringify(data));
      }
      const bytes = await readFile(path.join(root,url));
      if (url.endsWith('.webp')) {
        requests.push(path.basename(url));
        await new Promise(r=>setTimeout(r,350));
        if(fail) return res.writeHead(200,{'Cache-Control':'no-store','Content-Type':'image/webp'}).end('broken');
      }
      res.writeHead(200,{'Content-Type':mime[path.extname(url)] || 'application/octet-stream','Cache-Control':url.endsWith('.webp')?'public,max-age=31536000,immutable':'no-cache'}).end(bytes);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r)); t.after(()=>server.close());
  const browser = await launchBrowser(); t.after(()=>browser.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const dpr of [1,2,3]) {
    const context = await browser.newContext({deviceScaleFactor:dpr,viewport:{width:1600,height:900}});
    const page = await context.newPage(); requests=[]; indices=0; omitBTC=dpr===1; fail=dpr===1;
    const violations=[]; await page.exposeFunction('recordLogoViolation',v=>violations.push(v));
    await page.addInitScript(()=>document.addEventListener('securitypolicyviolation',e=>window.recordLogoViolation(e.violatedDirective)));
    await installNetworkMocks(page,[]);
    await page.goto(origin+'/index.html');
    const badge = page.locator('.coin-badge[data-logo="ETH"]'), canvas=badge.locator('canvas');
    const btc = page.locator('.coin-badge[data-logo="BTC"]');
    await badge.waitFor({state:'visible',timeout:10000});
    if (fail) {
      await page.waitForFunction(()=>performance.getEntriesByType('resource').some(e=>e.name.endsWith('.webp')));
      assert.equal(await canvas.count(),0); assert.equal(await badge.evaluate(el=>getComputedStyle(el,'::before').visibility),'visible');
      await context.setOffline(true); await page.waitForTimeout(5500); assert.equal(await canvas.count(),0);
      fail=false; await context.setOffline(false);
    }
    await canvas.waitFor({timeout:15000});
    assert.equal(await canvas.evaluate(el=>el.width),index.sheets[dpr-1].size);
    assert.deepEqual([...new Set(requests)],[index.sheets[dpr-1].file]);
    if (dpr===1) {
      assert.equal(await btc.locator('canvas').count(),0);
      // Use an un-routed page for cache verification: Playwright routing disables HTTP cache.
      const cachePage=await context.newPage(); await cachePage.goto(origin+'/assets/images/logo-index.json');
      const file=origin+'/assets/images/'+index.sheets[0].file;
      const fetchImage=async url=>{const image=new Image();image.src=url;await image.decode();};
      await cachePage.evaluate(fetchImage,file); const before=requests.length;
      await cachePage.reload(); await cachePage.evaluate(fetchImage,file); assert.equal(requests.length,before); await cachePage.close();
      const manifests=indices; await page.reload(); await canvas.waitFor(); assert.equal(indices,manifests);
      assert.equal(await btc.locator('canvas').count(),0); omitBTC=false;
      await page.clock.setFixedTime(new Date(Date.now()+310000)); await btc.locator('canvas').waitFor({timeout:12000});
      assert.ok(indices>manifests); assert.equal(await btc.locator('[style]').count(),0);
      // Fractional layout zoom must choose the right resolution, not change the tile address.
      for(const [zoom,n] of [[1.25,40],[2.25,60],[0.8,20]]) {
        await page.evaluate(z=>{document.querySelector('.coin-badge[data-logo="BTC"]').style.zoom=z; for(const b of document.querySelectorAll('.coin-badge')) b.style.zoom=z;},zoom);
        await page.waitForFunction(n=>document.querySelector('.coin-badge[data-logo="BTC"] canvas')?.width===n,n,{timeout:10000});
        assert.ok(await btc.locator('canvas').evaluate(el=>el.getContext('2d').getImageData(0,0,el.width,el.height).data.some((v,i)=>i%4===3&&v>0)));
      }
    }
    assert.deepEqual(violations,[]); await context.close();
  }
});
