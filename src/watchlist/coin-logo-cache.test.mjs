import test from 'node:test';
import assert from 'node:assert/strict';
import {parseIndex, logoIndex, REFRESH_MS} from './coin-logo-cache.js';
const data = {columns:32,keys:['PEPE','bz','币安人生'],sheets:[{size:20,file:'coin-logos-0123456789ab.webp'}]};
test('exact, folded and contract aliases; missing keys never fetch',()=>{
  const index=parseIndex(data);
  assert.equal(index.tile(['1000PEPE','PEPE']),0); assert.equal(index.tile(['BZ']),1);
  assert.equal(index.tile(['币安人生']),2); assert.equal(index.tile(['NEW']),undefined);
});
test('slow index coalesces, negative cache survives reload and expires into a new release',async t=>{
  let now=100, calls=0, finish, saved;
  t.mock.method(Date,'now',()=>now);
  globalThis.localStorage={getItem:()=>saved,setItem:(_,v)=>{saved=v;}};
  t.mock.method(globalThis,'fetch',async()=>{calls++; await new Promise(r=>{finish=r;}); return {ok:true,json:async()=>data};});
  const tasks=[logoIndex(),logoIndex()]; assert.equal(calls,1); finish(); await Promise.all(tasks);
  const reload=await import('./coin-logo-cache.js?reload'); assert.equal((await reload.logoIndex()).tile(['NEW']),undefined); assert.equal(calls,1);
  now+=REFRESH_MS; data.keys.push('NEW'); const update=reload.logoIndex(); finish(); assert.equal((await update).tile(['NEW']),3);
  delete globalThis.localStorage;
});
