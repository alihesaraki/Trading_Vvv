/* Alert records stay on this origin. A synchronous, per-change write-ahead journal
   bridges the existing commit-before-notify contract to asynchronous IndexedDB.
   A checkpoint never removes journal entries until its IDB transaction completes. */
(() => {
    const scope = window.tradingScope || '';
    const prefix = 'tv.alert.wal:', epoch = 'tv.alert.checkpoint', dbName = scope + 'tv-browser-alerts';
    const disk = {getItem:k=>localStorage.getItem(scope+k),setItem:(k,v)=>localStorage.setItem(scope+k,v),removeItem:k=>localStorage.removeItem(scope+k)};
    const lock = dbName + ':checkpoint';
    /* `code` lets the loader tell the person what happened: 'database-missing' = the checkpoint marker survived but IndexedDB was emptied. */
    class AlertStorageError extends Error {
        constructor(code, message) { super(message); this.name = 'AlertStorageError'; this.code = code; }
    }
    const done = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = tx.onerror = () => reject(tx.error || Error('Alert transaction aborted')); });
    const result = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    /* Keys are zero-padded by timestamp, so lexical order is also the commit order across tabs. */
    const journal = () => Object.keys(localStorage).filter(k => k.startsWith(scope+prefix)).map(k=>k.slice(scope.length)).sort();
    const parse = key => JSON.parse(disk.getItem(key));
    /* `options.signal`: the caller gave up waiting (see loader.js). A late result must not install the store into a page that already started
       on the localStorage fallback, because the alert list would then change source in the middle of a session. */
    window.openLocalAlertDB = async function (options = {}) {
        const abandoned = () => options.signal?.aborted === true;
        const active = disk.getItem(epoch) !== null;
        if (!navigator.locks || !window.indexedDB) {
            if (active) throw new AlertStorageError('unsupported-browser', 'This browser cannot open the existing alert database.');
            return;
        }
        const open = indexedDB.open(dbName, 1);
        open.onupgradeneeded = () => { open.result.createObjectStore('records'); open.result.createObjectStore('meta'); };
        const db = await result(open);
        if (abandoned()) { db.close(); return; }
        let base = new Map(), version, scheduled = false, channel;
        const apply = (rows, patch) => { for (const [id, text] of patch) text === null ? rows.delete(id) : rows.set(id, text); };
        /* Reads overlay pending localStorage patches on the last IndexedDB snapshot; callers see committed intent before checkpointing. */
        function current() { const rows = new Map(base); for (const key of journal()) apply(rows, parse(key) || []); return rows; }
        /* Serialize cross-tab checkpoints; journal entries remain the recovery source until the IDB transaction has completed. */
        /* Alerts created while this database was unavailable were kept in the legacy list. Only ids the database does not have are added, so a
           deleted alert cannot come back: migration removed the legacy list, hence it holds nothing but what the fallback session created. */
        async function adoptFallbackRecords(records) {
            const legacy = parse('alerts');
            if (!Array.isArray(legacy) || !legacy.length || legacy.some(a => !a || typeof a.id !== 'string')) return false;
            const known = new Set(await result(records.getAllKeys()));
            for (const a of legacy) if (!known.has(a.id)) records.put(JSON.stringify(a), a.id);
            return true;
        }
        async function checkpoint() {
            await navigator.locks.request(lock, async () => {
                const keys = journal(), tx = db.transaction(['records','meta'], 'readwrite'), finished = done(tx);
                const records = tx.objectStore('records'), meta = tx.objectStore('meta');
                const legacySnapshot = disk.getItem('alerts');
                if (abandoned() && !version) { await finished; return; }
                const token = await result(meta.get('revision'));
                /* First open migrates the legacy array only after the existing validator has had a chance to reject malformed records. */
                if (!token) {
                    if (disk.getItem(epoch) !== null) {
                        /* The marker says alerts were migrated, yet the database is empty (the browser cleared IndexedDB on its own).
                           Starting from the legacy list would silently resurrect stale alerts, and rebuilding from the journal is a data decision
                           for the person, so nothing is written or removed here. The abort rejects `finished` by design. */
                        tx.abort();
                        await finished.catch(() => {});
                        throw new AlertStorageError('database-missing', 'The alert checkpoint exists but the alert database is empty.');
                    }
                    const legacy = parse('alerts') ?? [];
                    if (!Array.isArray(legacy) || legacy.some(a => !a || typeof a.id !== 'string') || new Set(legacy.map(a => a.id)).size !== legacy.length) {
                        await finished; return; // let the legacy validator quarantine malformed records before migration
                    }
                    for (const a of legacy) records.put(JSON.stringify(a), a.id);
                }
                /* Refresh the base snapshot after another tab's revision; otherwise apply this checkpoint's patches in memory. */
                const adopted = token ? await adoptFallbackRecords(records) : false;
                const shouldRead = token !== version || !token || adopted;
                const patches = keys.map(key => parse(key) || []);
                for (const patch of patches) for (const [id, text] of patch) text === null ? records.delete(id) : records.put(text, id);
                const next = !token || keys.length || adopted ? crypto.randomUUID() : token;
                if (next !== token) meta.put(next, 'revision');
                const fresh = shouldRead ? await result(records.getAll()) : null;
                await finished;
                if (fresh) base = new Map(fresh.map(text => [JSON.parse(text).id, text]));
                else for (const patch of patches) apply(base, patch);
                version = next;
                if (disk.getItem(epoch) !== next) disk.setItem(epoch, next);
                for (const key of keys) disk.removeItem(key);
                if ((!token || adopted) && !abandoned() && disk.getItem('alerts') === legacySnapshot) disk.removeItem('alerts');
            });
        }
        await checkpoint();
        if (abandoned()) { db.close(); return; }
        if (!version) { db.close(); return; }
        /* Coalesce rapid writes into one checkpoint; remote changes request the storage event expected by the legacy alert UI. */
        function schedule(remote = false) {
            if (remote) needsReload = true;
            if (scheduled) return;
            scheduled = true;
            setTimeout(async () => {
                scheduled = false;
                try {
                    await checkpoint();
                    if (needsReload) { needsReload = false; window.dispatchEvent(new StorageEvent('storage', {key:'alerts'})); }
                } catch (err) { console.error('Alert checkpoint failed; pending changes remain in browser storage.', err); }
            }, 20);
        }
        let needsReload = false;
        window.browserAlertRecords = {
            get() { return [...current().values()].map(text => JSON.parse(text)); },
            /* Persist only the diff as a write-ahead patch; the async checkpoint must not delay the existing synchronous API. */
            set(list) {
                if (disk.getItem(epoch) !== version) { schedule(true); return false; }
                const old = current(), patch = [];
                for (const a of list) { const text = JSON.stringify(a); if (text !== old.get(a.id)) patch.push([a.id, text]); old.delete(a.id); }
                for (const id of old.keys()) patch.push([id, null]);
                if (patch.length) {
                    const order = Math.max(Date.now(), Number(journal().at(-1)?.slice(prefix.length).split(':')[0] || 0) + 1);
                    disk.setItem(prefix + String(order).padStart(16, '0') + ':' + crypto.randomUUID(), JSON.stringify(patch));
                    schedule(); try { channel?.postMessage('changed'); } catch (_) { /* storage events remain available */ }
                }
                return true;
            }
        };
        if (window.BroadcastChannel) { channel = new BroadcastChannel(dbName); channel.onmessage = () => schedule(true); }
        addEventListener('storage', e => { if (e.key === epoch || e.key?.startsWith(prefix)) schedule(true); });
        if (disk.getItem(epoch) !== version || journal().length) schedule(true);
    };
})();
