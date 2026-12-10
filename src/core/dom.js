/* ---------- Safe DOM helpers ----------
   - esc(value)  escapes text for use inside HTML text or a quoted attribute (& < > " ' `)
   - h(tag, props, ...children)  builds an element without innerHTML: props.class/className, props.dataset, props.style (object),
     on* functions become listeners, other keys become attributes (null/false skipped); children may be strings, nodes or arrays.
   Depends on: the browser `document` only. */
/* Escapes everything that could break out of HTML text or a quoted attribute (including backtick, for template strings used as markup). */
const esc = t => String(t == null ? '' : t).replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
/* Preferred over innerHTML + esc(): text goes in through createElement/append, so user- or exchange-controlled strings can never turn into markup. */
function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
        if (v == null || v === false)
            continue;
        if (k === 'class' || k === 'className')
            el.className = v;
        else if (k === 'dataset')
            Object.assign(el.dataset, v);
        else if (k === 'style' && typeof v === 'object')
            Object.assign(el.style, v);
        else if (k.startsWith('on') && typeof v === 'function')
            el.addEventListener(k.slice(2).toLowerCase(), v);
        else
            el.setAttribute(k, v === true ? '' : v);
    }
    const add = c => {
        if (Array.isArray(c))
            c.forEach(add);
        else if (c != null && c !== false)
            el.append(c instanceof Node ? c : String(c));
    };
    children.forEach(add);
    return el;
}
/* true when a key event comes from a text field (shortcuts must not fire) */
const isTypingTarget = t => !!(t && (t.isContentEditable || t.closest?.('input,textarea,select,[contenteditable="true"]')));
/* Removes the static loading skeleton from index.html (#skel). Safe to call many times and without a document. */
const dropSkeleton = () => { if (typeof document !== 'undefined') document.getElementById('skel')?.remove(); };
export { esc, h, isTypingTarget, dropSkeleton };
