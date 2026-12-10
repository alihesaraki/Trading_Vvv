import { $ } from '../../core/bootstrap.js';
import { INDREG } from './kit.js';
import { closeTypeMenu } from '../../chart/chart-type.js';
/* Indicators dropdown menu (button, positioning, keyboard close, pick). onPick(type) adds the indicator in engine.js; modelOf(type) returns its model (name). */
export const INDMENU = (function () {
    function bind(onPick, modelOf) {
        $('imenu').innerHTML = INDREG.types().map(t => `<button data-t="${t}"><b>${modelOf(t).name}</b></button>`).join('');
        /* Position inside the app viewport and account for mobile safe-area insets; the menu may open above the button when space is short. */
        function positionIndicatorMenu() {
            const button = $('btnInd'), menu = $('imenu'), main = $('main');
            const b = button.getBoundingClientRect(), m = main.getBoundingClientRect();
            menu.style.left = '8px';
            menu.style.right = 'auto';
            menu.style.top = '8px';
            const width = menu.offsetWidth || 220, height = menu.offsetHeight || 260;
            const safeRight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-right')) || 0;
            const safeLeft = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-left')) || 0;
            const left = Math.max(8 + safeLeft, Math.min(b.left - m.left, main.clientWidth - width - 8 - safeRight));
            const below = b.bottom - m.top + 3;
            const top = below + height <= main.clientHeight - 8 ? below : Math.max(8, b.top - m.top - height - 3);
            menu.style.left = left + 'px';
            menu.style.top = top + 'px';
        }
        /* Keep the menu button's expanded state in sync for assistive technology and close competing popovers first. */
        $('btnInd').onclick = () => {
            const open = $('imenu').hidden;
            $('imenu').hidden = !open;
            $('btnInd').setAttribute('aria-expanded', String(open));
            $('pop').hidden = true;
            closeTypeMenu();
            if (open)
                positionIndicatorMenu();
        };
        addEventListener('resize', () => {
            if (!$('imenu').hidden)
                positionIndicatorMenu();
        });
        addEventListener('keydown', e => {
            if (e.key === 'Escape' && !$('imenu').hidden) {
                $('imenu').hidden = true;
                $('btnInd').setAttribute('aria-expanded', 'false');
            }
        });
        /* One container listener handles every registry-generated row without attaching a handler to each button. */
        $('imenu').onclick = e => {
            const t = e.target.closest('button')?.dataset.t;
            if (!t)
                return;
            $('imenu').hidden = true;
            $('btnInd').setAttribute('aria-expanded', 'false');
            onPick(t);
        };
    }
    return { bind };
})();
