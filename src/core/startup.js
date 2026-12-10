import { appEvents, APP_EVENTS } from './events.js';
import { currentTimeZone } from './time-format.js';
/* ---------- Start ---------- */
/* Single start signal. Features that need init work (ticker-data loads the coin list, chart and socket; candle-colors applies the saved
   colours) subscribe to APP_START when their module is evaluated, so this module must stay last in the import list of src/application.js.
*/
/* The date dialog names the zone the chart really uses (a saved 'auto' shows the browser's zone) and follows later changes from Settings or another tab. */
const timezoneLabel = document.getElementById('replay-tz-label');
if (timezoneLabel) {
    const showTimeZone = () => { timezoneLabel.textContent = currentTimeZone(); };
    showTimeZone();
    addEventListener('tzchange', showTimeZone);
}
appEvents.emit(APP_EVENTS.APP_START);
