import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {selectSheet,loadSheet} from './logo-atlas.js';
const {sheets}=JSON.parse(await readFile(new URL('../../assets/images/logo-index.json',import.meta.url)));
test('display pixels determine just one sheet',()=>{
  for(const [i,dpr] of [1,2,3].entries()) assert.equal(selectSheet(sheets,20*dpr,false),sheets[i]);
  assert.equal(selectSheet(sheets,25,false),sheets[1]); assert.equal(selectSheet(sheets,60,true),sheets[0]);
});
test('failed decode backs off; a successful retry stays cached',async t=>{
  let requests=0, now=200; t.mock.method(Date,'now',()=>now); t.mock.method(console,'warn',()=>{});
  globalThis.Image=class {async decode(){if(++requests===1)throw Error('offline');}};
  const file=sheets[0].file;
  assert.deepEqual(await Promise.all([loadSheet(file),loadSheet(file)]),[null,null]);
  assert.equal(await loadSheet(file),null); assert.equal(requests,1);
  now+=2000; assert.ok(await loadSheet(file)); await loadSheet(file); assert.equal(requests,2);
});
