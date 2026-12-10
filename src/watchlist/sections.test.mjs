import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFragments} from '../../tests/helpers/load-fragments.mjs';

// Keep manual order independent from market-cap sorting and recover gracefully when a saved group no longer exists.
test('manual positions precede unranked symbols; stale section ids fall back to the top group',()=>{
  const el={addEventListener(){}}, {exposed:w}=loadFragments({bundle:'app',files:['watchlist/sections.js'],globals:{bindWatchlistInteractions(){},ord:['ETHUSDT'],secs:[{id:'a'}],secOf:{ETHUSDT:'a',BTCUSDT:'deleted'},sortKey:null,byCapDesc:(a,b)=>b.cap-a.cap,$:()=>el,document:el,addEventListener(){},appEvents:{on(){}},APP_EVENTS:{}},expose:['gidOf','sortList']});
  const rows=[{s:'SOLUSDT',cap:2},{s:'BTCUSDT',cap:3},{s:'ETHUSDT',cap:1}];
  assert.deepEqual(w.sortList(rows).map(r=>r.s),['ETHUSDT','BTCUSDT','SOLUSDT']);
  assert.equal(w.gidOf('ETHUSDT'),'a'); assert.equal(w.gidOf('BTCUSDT'),0); assert.equal(w.gidOf('SOLUSDT'),0);
});
