import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFragments} from '../../tests/helpers/load-fragments.mjs';

// Exercise the pure row filters/sort with only their state inputs stubbed; no panel DOM is needed.
test('status, trimmed symbol search and descending trigger sort work independently',()=>{
  const {exposed:p}=loadFragments({bundle:'app',files:['alerts/alert-panel-state.js'],globals:{KEYS:{},alertSearch:'  btc  ',alertStatusFilter:'paused',alertSort:'triggered-desc',alertSummaryText:()=>''},expose:['alertMatchesSearch','alertMatchesStatus','sortAlertRows']});
  const a={s:'BTCUSDT',paused:true},b={s:'ETHUSDT',lastTriggered:12};
  assert.ok(p.alertMatchesSearch(a)&&p.alertMatchesStatus(a)); assert.ok(!p.alertMatchesSearch(b)&&!p.alertMatchesStatus(b)); assert.deepEqual(p.sortAlertRows([a,b]),[b,a]);
});
