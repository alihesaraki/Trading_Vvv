/* Custom confirmation dialog (replaces the browser's confirm()). askConfirm(message, onYes, { okLabel, title }) -> closes on Esc, backdrop click or Cancel. */
export function askConfirm(message, onYes, opts = {}) {
    const anchor = opts.anchor || document.activeElement;
    /* Remove any previous backdrop so a second confirmation cannot stack over the first one. */
    const old = document.querySelector('.cf-back');
    if (old) old.remove();
    const back = document.createElement('div'); back.className = 'cf-back';
    const box = document.createElement('div'); box.className = 'cf-box'; box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-modal', 'true'); box.tabIndex = -1;
    const title = document.createElement('div'); title.className = 'cf-title'; title.textContent = opts.title || 'Confirm';
    const text = document.createElement('div'); text.className = 'cf-text'; text.textContent = message;
    const row = document.createElement('div'); row.className = 'cf-row';
    const no = document.createElement('button'); no.type = 'button'; no.className = 'cf-btn'; no.textContent = 'Cancel';
    const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'cf-btn cf-danger'; yes.textContent = opts.okLabel || 'Delete';
    const close = () => { document.removeEventListener('keydown', key, true); back.remove(); };
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    no.onclick = close;
    /* Close before invoking the caller: the callback may synchronously remove or replace the UI that opened this dialog. */
    yes.onclick = () => { close(); onYes(); };
    back.onmousedown = e => { if (e.target === back) close(); };
    document.addEventListener('keydown', key, true);
    row.append(no, yes); box.append(title, text, row); back.append(box); document.body.append(back);
    // Compact popover next to the trigger (desktop); mobile keeps the centred layout via CSS.
    if (anchor && anchor.getBoundingClientRect && window.innerWidth > 743) {
        const r = anchor.getBoundingClientRect();
        if (r.width || r.height) {
            back.classList.add('cf-pop'); box.classList.add('cf-pop-box');
            const w = box.offsetWidth, h = box.offsetHeight;
            box.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) + 'px';
            const below = r.bottom + 6 + h < window.innerHeight;
            box.style.top = (below ? r.bottom + 6 : Math.max(8, r.top - h - 6)) + 'px';
        }
    }
    yes.focus();
}
