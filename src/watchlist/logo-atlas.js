export function selectSheet(sheets, pixels, saveData) {
    return saveData ? sheets[0] : sheets.find(s => s.size >= pixels) || sheets.at(-1);
}
// Back off after each failure; stop after three attempts for this asset.
// Online recovery or a new content hash opens a new retry budget.
const loads = new Map();
export function loadSheet(file, now = Date.now()) {
    let slot = loads.get(file);
    if (!slot) { slot = {attempts:0, after:0}; loads.set(file, slot); }
    if (slot.task) return slot.task;
    if (slot.after > now) return Promise.resolve(null);
    slot.task = (async () => {
        const image = new Image();
        let timeout;
        try {
            image.src = 'assets/images/' + file;
            await Promise.race([image.decode(), new Promise((_, reject) => {
                timeout = setTimeout(() => { image.removeAttribute('src'); reject(Error('Logo decode timed out')); }, 30000);
            })]);
            return image;
        } finally { clearTimeout(timeout); }
    })().catch(error => {
        console.warn('Logo sheet unavailable:', file, error);
        slot.after = Date.now() + [2000, 10000, Infinity][Math.min(slot.attempts++, 2)];
        slot.task = null;
        return null;
    });
    return slot.task;
}
export function resetFailedSheets() {
    for (const [file, slot] of loads) if (!slot.task) loads.delete(file);
}
export function pruneSheets(sheets) {
    for (const file of loads.keys()) if (!sheets.some(s => s.file === file)) loads.delete(file);
}
