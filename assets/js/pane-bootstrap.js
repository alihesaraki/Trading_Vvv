// Runs before the chart starts. Only the CSS side lives here: the application parses ?pane= itself (PANE in core/bootstrap.js),
// so nothing is published as a global.
(() => {
    const isPane = /[?&]pane=[1-3](?:&|$)/.test(location.search);
    if (!isPane) return;
    document.documentElement.classList.add('pane');
    for (const sheet of document.styleSheets) {
        try {
            for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
                const rule = sheet.cssRules[i];
                if (rule.type !== CSSRule.MEDIA_RULE) continue;
                if (/max-(width|height)|pointer:\s*coarse|orientation/.test(rule.media.mediaText)) sheet.deleteRule(i);
                else if (/min-width:\s*821px/.test(rule.media.mediaText)) rule.media.mediaText = 'all';
            }
        } catch { /* A cross-origin stylesheet may not expose its rules. */ }
    }
})();
