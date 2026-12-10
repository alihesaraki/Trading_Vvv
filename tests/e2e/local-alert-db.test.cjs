/* Standalone real-browser storage integration. Run with node --test when authorized. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { launchBrowser } = require('./browser.cjs');
const path = require('node:path');
test('legacy migration, durable journal replay, cross-tab updates and profile isolation', async () => {
    const browser = await launchBrowser();
    try {
        const setup = async context => {
            await context.route('https://alerts.test/**', route => route.fulfill({contentType:'text/html',body:'<!doctype html><title>Storage</title>'}));
            const page = await context.newPage(); await page.goto('https://alerts.test/'); return page;
        };
        const open = async page => {
            await page.addScriptTag({path:path.resolve(__dirname,'../../assets/js/alert-database.js')});
            await page.evaluate(() => window.openLocalAlertDB());
        };
        const ctx = await browser.newContext(), page = await setup(ctx);
        await page.evaluate(() => localStorage.setItem('alerts',JSON.stringify(Array.from({length:2100},(_,i)=>({id:'id'+i,s:'BTCUSDT'})))));
        await open(page);
        assert.equal(await page.evaluate(() => window.browserAlertRecords.get().length),2100);
        const tab = await ctx.newPage(); await tab.goto(page.url()); await open(tab);
        await page.evaluate(() => { const a = window.browserAlertRecords.get(); a.push({id:'new',s:'ETHUSDT'}); if (!window.browserAlertRecords.set(a)) throw Error('write rejected'); });
        await page.close();
        await tab.waitForFunction(() => window.browserAlertRecords.get().some(a=>a.id==='new'));
        await tab.reload(); await open(tab);
        assert.equal(await tab.evaluate(()=>window.browserAlertRecords.get().length),2101);
        const isolated = await setup(await browser.newContext()); await open(isolated);
        assert.equal(await isolated.evaluate(()=>window.browserAlertRecords.get().length),0);
    } finally { await browser.close(); }
});
