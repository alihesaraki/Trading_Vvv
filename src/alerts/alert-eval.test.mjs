import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFragments} from '../../tests/helpers/load-fragments.mjs';

// Only external effects are replaced. Tick conditions and candle proofs run in production code.
function engine(rows) {
  let leader=false; const events=[], handlers=new Map(), noop=()=>{};
  const ALERT_SESSION_STARTED_AT=0, happenedBeforeAlertSession=timeMs=>timeMs<ALERT_SESSION_STARTED_AT;
  const {exposed}=loadFragments({bundle:'app',files:['alerts/alert-conditions.js','alerts/alert-eval.js'], globals:{PANE:0,window:{},visitListener:noop,visitInterval:noop,loadAlertState:noop,startAlertLeaderElection:noop,addEventListener:noop,appEvents:{on:(key,fn)=>handlers.set(key,fn)},APP_EVENTS:{KLINE:'kline'},checkSymbolIndicatorAlerts:noop,alertLeaderListeners:[],alertListeners:[],loadRollingMoves:noop,saveRollingMoves:noop,ROLLING_SAVE_MS:5000,alertEngineRuns:()=>leader,alertNow:()=>180000,ALERT_SESSION_STARTED_AT,happenedBeforeAlertSession,indexedAlerts:()=>rows,isPriceAlert:a=>!a.drawingId,isDrawingAlert:a=>!!a.drawingId,isIndicatorAlert:a=>!!a.indicator,findAlertDrawing:()=>null,storedDrawingIds:()=>null,livePrice:()=>95,isUsablePrice:p=>Number.isFinite(p)&&p>0,fireAlert:a=>a.id,stopAlert:(a,reason)=>reason,commitAlertEntries:es=>events.push(...es)},expose:['checkAlerts']});
  return {...exposed,checkCrossingCandle:(symbol,kline)=>handlers.get('kline')({symbol,kline,interval:'1m'}),events,lead:()=>leader=true};
}
const row=(id,extra={})=>({id,s:'BTCUSDT',price:100,condition:'crossing',lastPrice:95,created:0,...extra});
test('only leader processes positive ticks; stopped, paused, indicator and unavailable drawings do not fire',()=>{
  const e=engine([row('live'),row('off',{paused:true}),row('done',{fired:1}),row('ind',{indicator:'rsi'}),row('draw',{drawingId:'d'}),row('late',{candles:1,windowStartBar:0,candleInterval:'1m'})]);
  e.checkAlerts('BTCUSDT',101); e.lead(); for(const p of [NaN,0,-1]) e.checkAlerts('BTCUSDT',p); assert.deepEqual(e.events,[]);
  e.checkAlerts('BTCUSDT',101); assert.deepEqual(e.events,['live','expired']);
});
test('repeating tick respects cooldown up to and including its exact boundary',()=>{
  const e=engine([row('tooEarly',{trigger:'every',lastTriggered:179001,cooldownMs:1000}),row('ready',{trigger:'every',lastTriggered:179000,cooldownMs:1000})]); e.lead(); e.checkAlerts('BTCUSDT',101); e.checkAlerts('BTCUSDT',102); assert.deepEqual(e.events,['ready']);
});
test('a candle straddling the reference price of a percentage alert neither throws nor fires',()=>{
  const e=engine([row('pct',{condition:'moving_up_pct',base:100,amount:5,price:100}),row('level',{condition:'crossing'})]); e.lead();
  assert.doesNotThrow(()=>e.checkCrossingCandle('BTCUSDT',{x:true,t:60000,T:119999,o:95,l:92,h:101,c:96}));
  assert.deepEqual(e.events,['level']);
});
test('only valid closed candles trigger; skip pre-creation, replayed, paused and out-of-range levels',()=>{
  const e=engine([row('wick'),row('replay',{lastTriggered:60000}),row('future',{created:60001}),row('outside',{price:140}),row('paused',{paused:true})]); e.lead(); const k={x:true,t:60000,T:119999,o:95,l:92,h:101,c:96};
  for(const patch of [{x:false},{T:120000},{l:97},{h:'nan'}]) e.checkCrossingCandle('BTCUSDT',{...k,...patch}); assert.deepEqual(e.events,[]); e.checkCrossingCandle('BTCUSDT',k); assert.deepEqual(e.events,['wick']);
});
