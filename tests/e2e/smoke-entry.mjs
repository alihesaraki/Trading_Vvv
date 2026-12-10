// White-box smoke probes only. Bundled in memory by the test server, never shipped in dist.
import '../../src/application.js';
import {state} from '../../src/core/state.js';
import {features} from '../../src/core/features.js';
import {appEvents, APP_EVENTS} from '../../src/core/events.js';
import {chart,series} from '../../src/chart/chart.js';
import {setBars,setChartType,CHART_TYPES} from '../../src/chart/chart-type.js';
import {openBgSet} from '../../src/chart/candle-colors.js';
import {wanted} from '../../src/data/websocket.js';
import {addAlert} from '../../src/alerts/alert-normalize.js';
import {pauseAlert,resumeAlert,updateAlert,duplicateAlert,removeAlert,restoreAlertSnapshots} from '../../src/alerts/alert-actions.js';
import {commitAlertEntries,fireAlert,alertLogEntries} from '../../src/alerts/alert-log.js';
import {activeAlerts,alertFireListeners,alertNow,runAlertTransaction,reloadAlertsFromStorage} from '../../src/alerts/alert-state.js';
Object.assign(globalThis,{appEvents,APP_EVENTS,chart,series,setBars,setChartType,CHART_TYPES,openBgSet,wanted,addAlert,pauseAlert,resumeAlert,updateAlert,duplicateAlert,removeAlert,restoreAlertSnapshots,commitAlertEntries,fireAlert,alertLogEntries,activeAlerts,alertFireListeners,alertNow,runAlertTransaction,reloadAlertsFromStorage,IND:features.indicators});
for (const key of ['sym','map','data','wsIdle','chartAlts']) Object.defineProperty(globalThis,key,{configurable:true,get:()=>state[key],set:v=>{state[key]=v;}});
