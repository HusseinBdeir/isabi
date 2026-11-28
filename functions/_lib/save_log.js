// Who saved the Manufacturing store, and when (owner 2026-11-28).
//
// On 2026-11-28 one save of mfg_web_store (row index revision 439, right after the afternoon top-up) dropped 74
// entries, among them 66 voided Excel copies of kept pairs, and nothing could say which seat, device or script made
// it: store_row_index keeps revision numbers only. Every save through /api/sync now leaves one line here, written after
// the head row took the new text (a refused or lost save leaves none):
//   saved_at   server clock;            doc_ts / prev_ts   the stamp written and the stamp it replaced;
//   row_rev    the row index revision whose index describes exactly the text this save stored (null when the index
//              was behind or had already moved on; a reader then gives the save's entries a later revision);
//   seat_id, email, role   from the session (a build ticket reads "build-ticket");
//   device_id  the device id the app sends with its save (blank from older apps and scripts);  shell  X-ISABI-Shell;
//   kind       'delta' or 'whole';   removed / removed_ids   how many entries the save took out of customRecords and
//              industryCustomRows, and the first SAVE_LOG_REMOVED_IDS_MAX of them as "<table>:<id>".
// A save made outside /api/sync (a top-up's Wrangler swap, a restore) leaves no line: its stamp shows up as a prev_ts
// no line wrote, which is how such a write is told apart. Lines older than SAVE_LOG_KEEP_DAYS are pruned on write.
// Never a reason to fail a save (the caller catches).

export const SAVE_LOG_KEEP_DAYS = 30;
export const SAVE_LOG_REMOVED_IDS_MAX = 40;
const DEVICE_ID_RE = /^[a-z0-9]{12,32}$/;
const SHELL_RE = /^\d{1,3}(?:\.\d{1,5}){1,3}$/;

export const SAVE_LOG_SCHEMA_STMTS = [
  `CREATE TABLE IF NOT EXISTS store_save_log (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     doc_key TEXT NOT NULL,
     saved_at TEXT NOT NULL,
     doc_ts TEXT NOT NULL DEFAULT '',
     prev_ts TEXT NOT NULL DEFAULT '',
     row_rev INTEGER,
     seat_id TEXT NOT NULL DEFAULT '',
     email TEXT NOT NULL DEFAULT '',
     role TEXT NOT NULL DEFAULT '',
     device_id TEXT NOT NULL DEFAULT '',
     shell TEXT NOT NULL DEFAULT '',
     kind TEXT NOT NULL DEFAULT '',
     removed INTEGER NOT NULL DEFAULT 0,
     removed_ids TEXT NOT NULL DEFAULT '[]'
   )`,
  'CREATE INDEX IF NOT EXISTS idx_store_save_log_saved ON store_save_log (doc_key, saved_at)',
  'CREATE INDEX IF NOT EXISTS idx_store_save_log_rev ON store_save_log (doc_key, row_rev)'
];

// The deploy applies the table (migrations/0001_schema.sql); it is made here only when a write finds it missing.
async function ensureSaveLogSchema(db) {
  for (const sql of SAVE_LOG_SCHEMA_STMTS) await db.prepare(sql).run();
}

function rowKeyOf(r) {
  if (!r || typeof r !== 'object') return '';
  const v = r.id != null && r.id !== '' ? r.id : r.code;
  return v == null ? '' : String(v).trim();
}

// Entries of customRecords and industryCustomRows that `prevDoc` holds and `nextDoc` does not, as "<table>:<id>".
export function removedRowIds(prevDoc, nextDoc) {
  const out = [];
  if (!prevDoc || typeof prevDoc !== 'object' || !nextDoc || typeof nextDoc !== 'object') return out;
  for (const part of ['customRecords', 'industryCustomRows']) {
    const p = prevDoc[part] && typeof prevDoc[part] === 'object' ? prevDoc[part] : null;
    if (!p) continue;
    const n = nextDoc[part] && typeof nextDoc[part] === 'object' ? nextDoc[part] : {};
    for (const [tbl, list] of Object.entries(p)) {
      if (!Array.isArray(list) || !list.length) continue;
      const next = Array.isArray(n[tbl]) ? n[tbl] : [];
      const keep = new Set();
      for (const r of next) { const k = rowKeyOf(r); if (k) keep.add(k); }
      for (const r of list) {
        const k = rowKeyOf(r);
        if (k && !keep.has(k)) out.push(`${tbl}:${k}`);
      }
    }
  }
  return out;
}

// One line for a save the head row has taken. `entry` = { docKey, session, deviceId, shell, prevTs, docTs, rowRev,
// delta, prevDoc, nextDoc, nowIso }.
export async function recordStoreSave(db, entry) {
  if (!db || !entry || typeof entry !== 'object') return false;
  const s =entry.session && typeof entry.session === 'object' ? entry.session : {};
  const removed = removedRowIds(entry.prevDoc, entry.nextDoc);
  const nowIso = String(entry.nowIso || new Date().toISOString());
  const dev = String(entry.deviceId == null ? '' : entry.deviceId).trim();
  const shell = String(entry.shell == null ? '' : entry.shell).trim();
  const rowRev = Number.isInteger(entry.rowRev) && entry.rowRev >= 0 ? entry.rowRev : null;
  const cutoff = new Date(Date.parse(nowIso) - SAVE_LOG_KEEP_DAYS * 86400000).toISOString();
  const docKey = String(entry.docKey || 'mfg_web_store');
  const write = () => db.batch([
    db.prepare(
      `INSERT INTO store_save_log (doc_key, saved_at, doc_ts, prev_ts, row_rev, seat_id, email, role, device_id, shell, kind, removed, removed_ids)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`
    ).bind(
      docKey,
      nowIso,
      String(entry.docTs || '').slice(0, 80),
      String(entry.prevTs || '').slice(0, 80),
      rowRev,
      s.build_ticket ? 'build-ticket' : String(s.sub || '').slice(0, 40),
      String(s.email || '').trim().toLowerCase().slice(0, 160),
      String(s.role || '').slice(0, 60),
      DEVICE_ID_RE.test(dev) ? dev : '',
      SHELL_RE.test(shell) ? shell : '',
      entry.delta ? 'delta' : 'whole',
      removed.length,
      JSON.stringify(removed.slice(0, SAVE_LOG_REMOVED_IDS_MAX).map(x => x.slice(0, 160)))
    ),
    db.prepare('DELETE FROM store_save_log WHERE doc_key = ?1 AND saved_at < ?2').bind(docKey, cutoff)
  ]);
  try {
    await write();
  } catch (err) {
    if (!/no such table/i.test(String((err && err.message) || err))) throw err;
    await ensureSaveLogSchema(db);
    await write();
  }
  return true;
}
