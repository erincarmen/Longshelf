/* Long Shelf sync: keeps this device's shelf and a private Supabase copy the same.
   Leave the two settings empty and none of this runs. Setup steps: supabase/SETUP.md */
(() => {
  "use strict";

  /* ---------- 1. Settings: the only two lines you edit ---------- */
  const SUPABASE_URL = "https://aoeiddexomlyztqfbspl.supabase.co";   // like https://abcdefgh.supabase.co
  const SUPABASE_KEY = "sb_publishable_nb0NRcgqrSwiiiSOAt4-TQ__nCtPGmz";   // the PUBLISHABLE key, starts with sb_publishable_. Never the secret key.

  // The Supabase library, pinned to one exact version. The browser refuses it if the file ever differs.
  const LIBRARY = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/dist/umd/supabase.js";
  const LIBRARY_HASH = "sha384-8iyj9fdzaHyaEbnrpV+/XO7DfQDpyCLUCXjvf8ZUSCdo2V6Tl2aFEkgp+PKsaN+p";

  const STATE_KEY = "long_shelf_sync_v1";   // what this device last saw in the cloud
  const AUTH_KEY = "long_shelf_auth_v1";    // your sign-in, kept by the Supabase library
  const ART = ["coverUrl", "coverRatio", "coverState", "coverCheckedAt", "coverWeak", "coverPicked", "spineColor", "bandColor", "textColor"];
  const KIND = ["category", "categoryCheckedAt", "categoryPicked"];
  const COVER = [...ART, ...KIND];

  const SHELVES = "_shelves";               // your shelf names and order travel as one extra row beside the books

  let app = null;            // the functions index.html hands over in start()
  let client = null;
  let state = null;
  let offset = 0;            // server clock minus this device's clock, in ms
  let applying = false;      // true while we write cloud changes into the shelf
  let running = null;
  let again = false;
  let timer = null;
  let lastRun = 0;
  let status = { state: "off", message: "", email: "", signedIn: false };

  /* ---------- 2. Small helpers ---------- */
  const canon = (v) => JSON.stringify(v, (_, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x);

  function hash(text) {      // a short fingerprint, so we needn't store a second copy of every book
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }

  // A note is recognised by its own content, so notes saved before sync existed need no id.
  function noteKey(note) {
    const filled = Object.entries(note).filter(([k, v]) => k !== "id" && v != null && v !== "");
    return hash(canon(Object.fromEntries(filled)));
  }

  // Three things are tracked apart: cover art and category (often filled in by the app itself), notes, and the rest.
  function parts(book) {
    const core = {}, cover = {};
    for (const [k, v] of Object.entries(book)) {
      if (k === "id" || k === "notes" || v === undefined) continue;
      (COVER.includes(k) ? cover : core)[k] = v;
    }
    return { core: hash(canon(core)), cover: hash(canon(cover)), notes: (book.notes || []).map(noteKey).sort() };
  }
  const sameParts = (a, b) => a.core === b.core && a.cover === b.cover && a.notes.join() === b.notes.join();

  const titleKey = (b) => `${b.title}|${b.author}`.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}|]+/gu, " ").replace(/ ?\| ?/g, "|").trim();
  const coverScore = (b) => (b.coverUrl && b.coverState === "ok" ? (b.coverWeak ? 1 : 2) : 0);

  function readState() {
    try {
      const s = JSON.parse(localStorage.getItem(STATE_KEY));
      if (s && s.books && s.edits && s.fresh) return s;
    } catch { /* start fresh */ }
    return { user: null, books: {}, edits: {}, fresh: {}, lastSync: 0 };
  }

  // The shelf must reach storage before the sync record does. The other way round, a crash
  // would make old books look like fresh edits.
  function persist() {
    try {
      const shelf = JSON.stringify(app.getBooks());
      if (localStorage.getItem(app.storageKey) !== shelf) localStorage.setItem(app.storageKey, shelf);
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
    } catch { /* storage full: the next sync works it out again */ }
  }

  function setStatus(next) {
    status = { ...status, ...next };
    app.onStatus?.({ ...status, lastSync: state?.lastSync || 0 });
  }

  /* ---------- 3. Notice what changed on this device ----------
     state.books = fingerprints of each book as last synced
     state.edits = differences since then, and when they were made */
  function scan(at = Date.now()) {
    if (!state.user) return;
    const here = new Set();
    for (const book of app.getBooks()) {
      here.add(book.id);
      const base = state.books[book.id];
      if (!base && app.isSample(book)) continue;
      const now = parts(book), before = state.edits[book.id] || {}, edit = {};
      for (const k of ["core", "cover"]) {
        if (base && !base.gone && base[k] === now[k]) continue;
        edit[k] = before[k]?.h === now[k] ? before[k] : { h: now[k], t: at };
      }
      if (edit.core || edit.cover) state.edits[book.id] = edit;
      else delete state.edits[book.id];
    }
    for (const [id, base] of Object.entries(state.books)) {
      if (!base.gone && !here.has(id) && !("gone" in (state.edits[id] || {}))) state.edits[id] = { gone: at };
    }
    for (const id of Object.keys(state.edits)) if (!here.has(id) && !state.books[id]) delete state.edits[id];
  }

  // On page load, a synced book that is missing without a recorded removal means browser storage
  // was lost, not that you deleted it. Forget we had it, and it downloads again.
  function recoverLostBooks() {
    const here = new Set(app.getBooks().map((b) => b.id));
    for (const [id, base] of Object.entries(state.books)) {
      if (!base.gone && !here.has(id) && !("gone" in (state.edits[id] || {}))) delete state.books[id];
    }
    scan(0);   // differences of unknown age lose to any dated edit
  }

  /* ---------- 4. Merge cloud rows into the shelf ---------- */
  function mergeBook(mine, theirs, known, edit, editedAt) {
    const m = parts(mine), t = parts(theirs);
    const winner = (k) => {
      if (m[k] === t[k]) return "same";
      if (known && m[k] === known[k]) return "theirs";    // only the cloud changed
      if (known && t[k] === known[k]) return "mine";      // only this device changed
      return "both";
    };
    const newest = (k) => {
      return edit[k]?.t && edit[k].t + offset > (editedAt?.[k] || 0) ? "mine" : "theirs";   // newest edit
    };
    const take = (isPart) => {
      for (const k of Object.keys(mine)) if (isPart(k)) delete mine[k];
      for (const k of Object.keys(theirs)) if (isPart(k)) mine[k] = theirs[k];
    };
    const core = winner("core"), cover = winner("cover");
    if (core === "theirs" || (core === "both" && newest("core") === "theirs")) {
      const rating = mine.rating;
      take((k) => k !== "id" && k !== "notes" && !COVER.includes(k));
      if (!known && !mine.rating && rating) mine.rating = rating;
    }
    if (cover === "theirs") take((k) => COVER.includes(k));
    if (cover === "both") {
      // Settle the picture and the category apart. What you chose by hand beats anything the app found,
      // however late the app found it. Between two choices, the later one wins.
      const more = (a, b) => (a === b ? "" : a > b ? "mine" : "theirs");
      const art = more(mine.coverPicked || 0, theirs.coverPicked || 0) || more(coverScore(mine), coverScore(theirs)) || newest("cover");
      const kind = more(mine.categoryPicked || 0, theirs.categoryPicked || 0) || more(mine.category ? 1 : 0, theirs.category ? 1 : 0) || newest("cover");
      if (art === "theirs") take((k) => ART.includes(k));
      if (kind === "theirs") take((k) => KIND.includes(k));
    }

    // Notes: keep everything either side added, drop only what one side deleted after both had it.
    const had = new Set(known?.notes), mineBy = new Map((mine.notes || []).map((n) => [noteKey(n), n]));
    const theirKeys = new Set(t.notes);
    const kept = theirs.notes.filter((n) => mineBy.has(noteKey(n)) || !had.has(noteKey(n)))
      .map((n) => mineBy.get(noteKey(n)) || n);
    const added = [...mineBy].filter(([key]) => !theirKeys.has(key) && !had.has(key)).map(([, n]) => n);
    const merged = [...kept, ...added];
    const keys = new Set(merged.map(noteKey));
    if (keys.size !== mineBy.size || [...keys].some((k) => !mineBy.has(k))) {
      if (added.length) merged.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
      mine.notes = merged;
    }
  }

  // Books added separately on two devices have different ids. Match by ISBN, then title and author.
  function adoptIds(books, rows, onServer, renamed) {
    const taken = new Set(books.map((b) => b.id));
    const strangers = new Set(books.filter((b) => !state.books[b.id] && !onServer.has(b.id)));
    for (const keyOf of [(b) => b.isbn, titleKey]) {
      for (const book of strangers) {
        const key = keyOf(book);
        const twin = key && rows.find((r) => !r.deleted_at && !taken.has(r.id) && keyOf(r.book) === key);
        if (!twin) continue;
        const old = book.id;
        book.id = twin.id;
        taken.add(twin.id);
        strangers.delete(book);
        renamed.set(old, twin.id);
        delete state.books[twin.id];
        delete state.edits[twin.id];
        if (state.edits[old]) state.edits[twin.id] = state.edits[old];
        delete state.edits[old];
      }
    }
  }

  // Two devices can upload the same library in the same few seconds, before either sees the other's.
  // state.fresh lists what this device just uploaded. If someone else's copy got there first, use theirs.
  function dropTwins(books, rows, list, renamed) {
    const mineIds = new Set(books.map((b) => b.id));
    const stampOf = new Map(list.map((r) => [r.id, r.updated_at]));
    for (const keyOf of [(b) => b.isbn, titleKey]) {
      for (const book of books) {
        const old = book.id, key = state.fresh[old] && stampOf.has(old) && keyOf(book);
        const twin = key && rows.find((r) => !r.deleted_at && !state.books[r.id] && !mineIds.has(r.id) && keyOf(r.book) === key);
        if (!twin) continue;
        const gap = Date.parse(twin.updated_at) - Date.parse(stampOf.get(old));
        if (gap > 0 || (gap === 0 && twin.id > old)) continue;   // ours was first: the other device yields
        const row = rows.findIndex((r) => r.id === old);
        if (row >= 0) rows.splice(row, 1);
        state.books[old] = { ...parts(book), ...state.books[old], v: stampOf.get(old) };
        if (state.edits[old]) state.edits[twin.id] = state.edits[old];
        state.edits[old] = { gone: Date.now(), twin: true };
        delete state.fresh[old];
        book.id = twin.id;
        mineIds.add(twin.id);
        renamed.set(old, twin.id);
      }
    }
  }

  function mergeAll(list, rows) {
    const onServer = new Set(list.map((r) => r.id));
    const before = canon(app.getBooks());
    const renamed = new Map();
    let books = app.getBooks().slice();
    if (list.some((r) => !r.deleted_at)) books = books.filter((b) => state.books[b.id] || !app.isSample(b));
    adoptIds(books, rows, onServer, renamed);
    dropTwins(books, rows, list, renamed);

    const byId = new Map(books.map((b) => [b.id, b]));
    const newcomers = [];
    for (const r of rows) {
      const mine = byId.get(r.id), edit = state.edits[r.id] || {}, base = state.books[r.id];
      const known = base && !base.gone ? base : null;
      const theirs = parts(r.book), at = r.data.edited || {};
      const seen = { v: r.updated_at, ...theirs, at, order: r.data.order };
      if (r.deleted_at) seen.gone = true;

      if (!mine) {
        if (!r.deleted_at && known && "gone" in edit) {
          // Removed here, changed there. It comes back only if they touched it later,
          // or wrote a note this device had never seen.
          const later = theirs.core !== known.core && (at.core || 0) > edit.gone + offset;
          const unseen = theirs.notes.some((k) => !known.notes.includes(k));
          if (!later && !unseen) { state.books[r.id] = seen; continue; }
        }
        if (!r.deleted_at) newcomers.push({ book: r.book, order: r.data.order });
        state.books[r.id] = seen;
        delete state.edits[r.id];
        continue;
      }
      if (r.deleted_at) {
        // Removed there. A first sync never removes anything, and neither do we lose newer work.
        const later = edit.core?.t && edit.core.t + offset > Date.parse(r.deleted_at);
        const unseen = known && parts(mine).notes.some((k) => !known.notes.includes(k));
        if (known && !later && !unseen) {
          books = books.filter((b) => b !== mine);
          state.books[r.id] = seen;
          delete state.edits[r.id];
          continue;
        }
        if (!known) { state.books[r.id] = seen; continue; }
      }
      mergeBook(mine, r.book, known, edit, at);
      state.books[r.id] = seen;
    }

    // Put new arrivals where they sit on the other device's shelf.
    for (const { book, order } of newcomers.sort((a, b) => a.order - b.order)) {
      const spot = books.findIndex((b) => state.books[b.id]?.order > order);
      books.splice(spot < 0 ? books.length : spot, 0, book);
    }
    if (canon(books) !== before || renamed.size) {
      applying = true;
      try { app.setBooks(books, renamed); } finally { applying = false; }
    }
    scan();
    persist();
    return onServer;
  }

  /* ---------- 5. Talk to the server ---------- */
  function must(res) {
    if (!res.error) return res.data;
    throw Object.assign(new Error(res.error.message || "Request failed"), { code: res.error.code, status: res.status ?? res.error.status });
  }

  async function fetchList() {      // ids and stamps only, so an ordinary check is a few KB
    const all = [];
    for (let from = 0; ; from += 500) {
      const page = must(await client.from("books").select("id,updated_at,deleted_at").order("id").range(from, from + 499));
      all.push(...page);
      if (page.length < 500) return all;
    }
  }

  async function fetchRows(ids) {
    const rows = [];
    for (let i = 0; i < ids.length; i += 40) {
      rows.push(...must(await client.from("books").select("id,data,updated_at,deleted_at").in("id", ids.slice(i, i + 40))));
    }
    return rows.filter((r) => r.data?.book).map((r) => ({ ...r, book: app.clean({ ...r.data.book, id: r.id }) }));
  }

  function giveOrder(books) {       // a sortable number per book, so shelf order can travel
    const orders = books.map((b) => state.books[b.id]?.order);
    for (let i = 0; i < books.length; i++) {
      if (Number.isFinite(orders[i])) continue;
      let end = i;
      while (end < books.length && !Number.isFinite(orders[end])) end++;
      const prev = orders[i - 1], next = orders[end], n = end - i;
      for (let j = 0; j < n; j++) {
        orders[i + j] = prev === undefined ? (next === undefined ? j : next - n + j)
          : next === undefined ? prev + 1 + j : prev + ((next - prev) * (j + 1)) / (n + 1);
      }
    }
    return orders;
  }

  async function push(user, onServer) {
    const books = app.getBooks(), orders = giveOrder(books);
    const inserts = [], updates = [];
    books.forEach((book, i) => {
      const base = state.books[book.id];
      if (!base && app.isSample(book)) return;
      const now = parts(book), edit = state.edits[book.id] || {};
      const isNew = !onServer.has(book.id);
      if (!isNew && (!base || (!base.gone && sameParts(base, now)))) return;
      const when = (k) => (edit[k]?.t ? Math.round(Math.min(edit[k].t, Date.now()) + offset) : base?.at?.[k] || 0);
      const at = { core: when("core"), cover: when("cover") };
      const data = JSON.parse(JSON.stringify({ book, edited: at, order: orders[i] }));   // a copy: you may keep editing
      (isNew ? inserts : updates).push({ id: book.id, data, base, seen: { ...now, at, order: orders[i] } });
    });

    let removals = Object.keys(state.edits).filter((id) =>
      "gone" in state.edits[id] && state.books[id] && !state.books[id].gone && onServer.has(id));
    const total = Object.values(state.books).filter((b) => !b.gone).length;
    const byHand = removals.filter((id) => !state.edits[id].twin).length;
    if (byHand > 10 && byHand > total / 4) {      // looks like a restored backup or an accident
      if (document.hidden) removals = [];                           // ask when you're looking
      else if (!app.confirmRemoval(byHand)) {
        removals.forEach((id) => { delete state.books[id]; delete state.edits[id]; });
        removals = [];
        again = true;
        persist();
      }
    }

    const saved = (item, row) => {
      if (state.user !== user) return;
      state.books[item.id] = { v: row.updated_at, ...item.seen };
      const edit = state.edits[item.id];
      for (const k of ["core", "cover"]) if (edit?.[k]?.h === item.seen[k]) delete edit[k];
      if (edit && !Object.keys(edit).length) delete state.edits[item.id];
    };

    // New books in batches. A row that already exists is left alone and merged next round.
    for (let i = 0; i < inserts.length; i += 20) {
      const batch = inserts.slice(i, i + 20);
      batch.forEach(({ id }) => { state.fresh[id] = 1; });
      again = true;                 // look once more afterwards, for twins from another device
      const rows = must(await client.from("books")
        .upsert(batch.map(({ id, data }) => ({ id, data })), { onConflict: "user_id,id", ignoreDuplicates: true })
        .select("id,updated_at"));
      const got = new Map(rows.map((r) => [r.id, r]));
      for (const item of batch) if (got.has(item.id)) saved(item, got.get(item.id));
      persist();
    }

    // Changes go through only if the row is still the version we merged with.
    const guarded = (id, version, change) => client.from("books").update(change)
      .eq("user_id", user).eq("id", id).eq("updated_at", version).select("id,updated_at");
    const jobs = [
      ...updates.map((item) => async () => {
        const [row] = must(await guarded(item.id, item.base.v, { data: item.data, deleted_at: null }));
        if (row) saved(item, row); else again = true;
      }),
      ...removals.map((id) => async () => {
        const base = state.books[id];
        const when = new Date(Math.min(state.edits[id].gone, Date.now()) + offset).toISOString();
        const [row] = must(await guarded(id, base.v, { deleted_at: when }));
        if (!row) { again = true; return; }
        state.books[id] = { ...base, v: row.updated_at, gone: true };
        if (state.edits[id] && "gone" in state.edits[id]) delete state.edits[id];
      })
    ];
    try {
      await Promise.all(Array.from({ length: 4 }, async () => { for (let job; (job = jobs.shift());) await job(); }));
    } finally { jobs.length = 0; persist(); }
  }

  async function round(user) {
    scan();
    const sent = Date.now();
    const serverNow = Date.parse(must(await client.rpc("server_time")));
    if (Number.isFinite(serverNow)) offset = serverNow - (sent + Date.now()) / 2;

    const all = await fetchList();
    const list = all.filter((r) => r.id !== SHELVES), shelvesRow = all.find((r) => r.id === SHELVES);
    let cloudShelves = null;
    if (shelvesRow && shelvesRow.updated_at !== state.shelvesV) {
      const [row] = must(await client.from("books").select("id,data").in("id", [SHELVES]));
      cloudShelves = row?.data?.shelves || {};
    }
    const here = new Set(app.getBooks().map((b) => b.id));
    const unmatched = app.getBooks().some((b) => !state.books[b.id] && !app.isSample(b));
    const rows = await fetchRows(list.filter((r) => {
      const base = state.books[r.id];
      return !base || base.v !== r.updated_at || (unmatched && !r.deleted_at && !here.has(r.id));
    }).map((r) => r.id));

    // Nothing below this line waits, so you can't edit halfway through a merge.
    if (state.user !== user) return;
    if (app.busy()) throw Object.assign(new Error("busy"), { busy: true });
    scan();
    if (cloudShelves) { state.shelves = cloudShelves; state.shelvesV = shelvesRow.updated_at; }
    if (state.shelves) {
      const merged = app.mergeShelves(app.getShelves(), app.cleanShelves(state.shelves));
      if (canon(merged) !== canon(app.getShelves())) app.setShelves(merged);
    }
    // A row missing from the list is never treated as a removal. Only deleted_at is.
    const onServer = mergeAll(list, rows);
    await pushShelves(user, shelvesRow);
    await push(user, onServer);
  }

  async function pushShelves(user, row) {
    const shelves = JSON.parse(JSON.stringify(app.getShelves()));
    const touched = shelves.orderT || shelves.cats || shelves.catOrder || Object.values(shelves.items).some((s) => s.t);
    if (row ? canon(shelves) === canon(state.shelves) : !touched) return;
    const [saved] = must(row
      ? await client.from("books").update({ data: { shelves } }).eq("user_id", user).eq("id", SHELVES).eq("updated_at", state.shelvesV).select("id,updated_at")
      : await client.from("books").upsert([{ id: SHELVES, data: { shelves } }], { onConflict: "user_id,id", ignoreDuplicates: true }).select("id,updated_at"));
    if (!saved) { again = true; return; }      // another device got there first: merge with it next round
    if (state.user !== user) return;
    state.shelves = shelves;
    state.shelvesV = saved.updated_at;
    persist();
  }

  /* ---------- 6. When to sync ---------- */
  function loadLibrary() {
    if (window.supabase?.createClient) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = LIBRARY;
      tag.integrity = LIBRARY_HASH;
      tag.crossOrigin = "anonymous";
      tag.onload = resolve;
      tag.onerror = () => { tag.remove(); reject(Object.assign(new Error("library"), { status: 0 })); };
      document.head.append(tag);
    });
  }

  async function connect() {
    if (client) return;
    await loadLibrary();
    client ||= window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { storageKey: AUTH_KEY, detectSessionInUrl: false },
      global: { fetch: (url, options) => fetch(url, { ...options, signal: options?.signal || AbortSignal.timeout(20000) }) }
    });
  }

  function explain(err) {
    const missing = ["PGRST202", "PGRST205", "42P01"].includes(err.code);
    if (missing) return { state: "error", message: "The cloud table isn't there yet. Run schema.sql in Supabase." };
    if (err.code === "42501" || err.status === 401 || err.status === 403) {
      return { state: "error", message: "The cloud refused access. Sign out, sign in again, then check schema.sql ran fully." };
    }
    if (!err.status || err.status >= 500) {
      return { state: "offline", message: "Can't reach the cloud. Changes are saved here and will sync later. If this lasts, check that your Supabase project isn't paused." };
    }
    return { state: "error", message: `Sync stopped: ${err.message}` };
  }

  async function run() {
    try {
      await connect();
      const { data, error } = await client.auth.getSession();
      const user = data?.session?.user;
      if (!user) {
        if (error && (!error.status || error.status >= 500)) throw error;
        return setStatus({ state: "signed-out", signedIn: false, email: "", message: "Not signed in on this device." });
      }
      if (state.user !== user.id) {
        state = { user: user.id, books: {}, edits: {}, fresh: {}, lastSync: 0 };
        scan(0);
      }
      state.email = user.email;
      setStatus({ state: "syncing", signedIn: true, email: user.email, message: "Syncing…" });
      for (let i = 0; i < 4; i++) {
        again = false;
        await round(user.id);
        if (!again) break;
      }
      if (!again) state.fresh = {};
      state.lastSync = Date.now();
      persist();
      setStatus({ state: "ok", message: `Synced at ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` });
      if (again) schedule(5000);
    } catch (err) {
      if (err.busy) { setStatus({ state: "waiting", message: "Waiting for you to finish, then syncing." }); schedule(3000); }
      else setStatus({ ...explain(err), signedIn: hasSignIn(), email: state.email || "" });
    }
  }

  function syncNow() {
    clearTimeout(timer);
    timer = null;
    lastRun = Date.now();
    // Only one tab syncs at a time.
    const locked = () => (navigator.locks
      ? navigator.locks.request("long-shelf-sync", { ifAvailable: true }, (lock) => (lock ? run() : schedule(3000)))
      : run());
    running ||= Promise.resolve(locked()).finally(() => { running = null; });
    return running;
  }
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => (running ? schedule(1000) : syncNow()), ms);
  }

  const hasSignIn = () => Boolean(localStorage.getItem(AUTH_KEY));

  function changed() {              // called by saveBooks()
    if (!app || applying) return;
    scan();
    persist();
    if (hasSignIn()) schedule(2000);
  }

  function start(hooks) {
    if (!SUPABASE_URL || !SUPABASE_KEY) return false;
    app = hooks;
    let role = "";
    try { role = JSON.parse(atob(SUPABASE_KEY.split(".")[1])).role; } catch { /* not the older key style */ }
    if (SUPABASE_KEY.startsWith("sb_secret_") || role === "service_role") {
      state = readState();
      app = null;
      hooks.onStatus?.({ state: "error", signedIn: false, email: "", lastSync: 0, message: "That is the secret key. Take it out of sync.js, replace it in Supabase, and use the publishable key." });
      return true;
    }
    state = readState();
    if (state.user) { recoverLostBooks(); persist(); }

    const wake = () => { if (hasSignIn() && !document.hidden && Date.now() - lastRun > 3000) syncNow(); };
    window.addEventListener("focus", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) wake();
      else if (timer && hasSignIn() && !running) syncNow();     // leaving with unsent changes: send them now
    });
    window.addEventListener("storage", (e) => {                 // another tab saved
      if (e.key === app.storageKey || e.key === app.shelvesKey) app.reload();
      if (e.key === STATE_KEY) state = readState();
    });

    if (hasSignIn()) window.LongShelfSync.ready = syncNow();      // the app waits for this before looking for covers
    else setStatus({ state: "signed-out", message: "Not signed in on this device." });
    return true;
  }

  async function signIn(email, password) {     // returns "" when it worked, or a message to show
    if (!app) return "Sync isn't set up correctly.";
    try {
      await connect();
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) {
        if (error.code === "invalid_credentials") return "That email and password don't match.";
        if (error.code === "email_not_confirmed") return "In Supabase, confirm this user, then try again.";
        return error.status && error.status < 500 ? error.message : explain(error).message;
      }
    } catch (err) { return explain(err).message; }
    await running;
    syncNow();
    return "";
  }

  async function signOut() {                   // this device only; books stay on it
    await running;
    if (client || hasSignIn()) {
      try { await connect(); await client.auth.signOut({ scope: "local" }); } catch { /* cleared below */ }
      localStorage.removeItem(AUTH_KEY);
    }
    clearTimeout(timer);
    setStatus({ state: "signed-out", signedIn: false, email: "", message: "Signed out. Your books are still on this device." });
  }

  window.LongShelfSync = { start, changed, syncNow, signIn, signOut };
})();
