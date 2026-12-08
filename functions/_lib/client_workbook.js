/**
 * ISABI Systems - Parameterized Client Workbook (.xlsx) Parser & Snapshot Builder
 * Pure JS + Web DecompressionStream('deflate-raw') + crypto.subtle.
 * Zero Microsoft runtime dependency; zero hardcoded tenant, currency, or country branches.
 */

export const MAX_XLSX_RAW_BYTES = 6 * 1024 * 1024;
export const MAX_XLSX_UNCOMPRESSED_BYTES = 12 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 64;
export const MAX_SHEET_ROWS = 10000;

const FORMULA_ERROR_RE = /^#(REF!|DIV\/0!|VALUE!|NAME\?|N\/A|NUM!|NULL!|GETTING_DATA|SPILL!|CALC!)/i;
const DANGEROUS_XML_RE = /<!(?:DOCTYPE|ENTITY)\b/i;

const MONTH_MAP = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function makeWorkbookError(status, code, error) {
  return { ok: false, status, code, error };
}

function decodeXmlEntities(str) {
  return String(str || '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, tok) => {
    if (tok === 'amp') return '&';
    if (tok === 'lt') return '<';
    if (tok === 'gt') return '>';
    if (tok === 'quot') return '"';
    if (tok === 'apos') return "'";
    if (tok.startsWith('#x') || tok.startsWith('#X')) {
      const cp = parseInt(tok.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : '';
    }
    if (tok.startsWith('#')) {
      const cp = parseInt(tok.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : '';
    }
    return '';
  });
}

function parseAttrMap(attrStr) {
  const out = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(String(attrStr || '')))) {
    out[m[1]] = decodeXmlEntities(m[2] != null ? m[2] : (m[3] || ''));
  }
  return out;
}

function excelColToIdx(letters) {
  let idx = 0;
  const up = String(letters || '').toUpperCase();
  for (let i = 0; i < up.length; i += 1) {
    const code = up.charCodeAt(i);
    if (code < 65 || code > 90) break;
    idx = idx * 26 + (code - 64);
  }
  return Math.max(0, idx - 1);
}

function normalizeZipPath(rawPath) {
  const cleaned = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = [];
  for (const seg of cleaned.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length) parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

async function decodeZipSliceBytes(slice, method, remainingBudget) {
  if (method === 0) {
    if (slice.byteLength > remainingBudget) {
      throw makeWorkbookError(413, 'zip_bomb', 'Workbook uncompressed XML exceeds 12 MB limit.');
    }
    return slice;
  }
  if (method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw makeWorkbookError(500, 'no_deflate', 'Deflate decompression unavailable in runtime.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(slice).catch(() => {});
    writer.close().catch(() => {});
    const reader = ds.readable.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        total += value.byteLength;
        if (total > remainingBudget) {
          try { await reader.cancel(); } catch (_) {}
          throw makeWorkbookError(413, 'zip_bomb', 'Workbook uncompressed XML exceeds 12 MB limit.');
        }
        chunks.push(value);
      }
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }
  throw makeWorkbookError(400, 'unsupported_compression', `Unsupported ZIP compression method ${method}.`);
}

function parseSharedStringsXml(xmlText) {
  const shared = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let sm;
  while ((sm = siRe.exec(xmlText))) {
    const parts = [];
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let tm;
    while ((tm = tRe.exec(sm[1]))) {
      parts.push(decodeXmlEntities(tm[1]));
    }
    shared.push(parts.join(''));
  }
  return shared;
}

function parseWorksheetXml(sheetTitle, xmlText, sharedStrings) {
  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xmlText))) {
    if (rows.length >= MAX_SHEET_ROWS) {
      throw makeWorkbookError(413, 'too_many_rows', `Sheet '${sheetTitle}' exceeds ${MAX_SHEET_ROWS} rows.`);
    }
    const rowCells = [];
    const cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    let fallbackCol = 0;
    while ((cm = cRe.exec(rm[1]))) {
      const attrs = parseAttrMap(cm[1] || '');
      const inner = cm[2] || '';
      const cellType = String(attrs.t || '').trim();
      const refMatch = String(attrs.r || '').match(/^([A-Za-z]+)\d+$/);
      const colIdx = refMatch ? excelColToIdx(refMatch[1]) : fallbackCol;
      fallbackCol = colIdx + 1;
      if (colIdx > 128) continue;
      while (rowCells.length <= colIdx) rowCells.push('');

      let val = '';
      if (cellType === 'inlineStr') {
        const tParts = [];
        const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(inner))) tParts.push(decodeXmlEntities(tm[1]));
        val = tParts.join('');
      } else if (cellType === 'str') {
        const vm = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
        val = vm ? decodeXmlEntities(vm[1]) : '';
      } else if (cellType === 's') {
        const vm = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
        const idx = vm ? Number(vm[1].trim()) : NaN;
        val = Number.isInteger(idx) && sharedStrings[idx] != null ? sharedStrings[idx] : '';
      } else if (cellType === 'b') {
        const vm = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
        val = vm && vm[1].trim() === '1' ? 'TRUE' : 'FALSE';
      } else if (cellType === 'e') {
        const vm = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
        const errCode = vm ? decodeXmlEntities(vm[1].trim()) : '#ERROR!';
        throw makeWorkbookError(
          422,
          'formula_error',
          `Formula error '${errCode}' in sheet '${sheetTitle}' row ${rows.length + 1}.`
        );
      } else {
        const vm = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
        val = vm ? decodeXmlEntities(vm[1].trim()) : '';
      }

      if (typeof val === 'string' && FORMULA_ERROR_RE.test(val.trim())) {
        throw makeWorkbookError(
          422,
          'formula_error',
          `Formula error '${val.trim()}' in sheet '${sheetTitle}' row ${rows.length + 1}.`
        );
      }
      rowCells[colIdx] = val;
    }
    rows.push(rowCells);
  }
  while (rows.length && rows[rows.length - 1].every(c => String(c == null ? '' : c).trim() === '')) {
    rows.pop();
  }
  return rows;
}

export async function unpackXlsxSheets(xlsxBytes) {
  if (!(xlsxBytes instanceof Uint8Array)) {
    return makeWorkbookError(400, 'invalid_xlsx', 'Invalid workbook byte stream.');
  }
  if (xlsxBytes.byteLength < 30) {
    return makeWorkbookError(400, 'invalid_xlsx', 'Uploaded file is too small to be a valid .xlsx workbook.');
  }
  if (xlsxBytes.byteLength > MAX_XLSX_RAW_BYTES) {
    return makeWorkbookError(413, 'xlsx_too_large', 'Workbook exceeds 6 MB upload limit.');
  }
  if (xlsxBytes[0] !== 0x50 || xlsxBytes[1] !== 0x4b || xlsxBytes[2] !== 0x03 || xlsxBytes[3] !== 0x04) {
    return makeWorkbookError(400, 'invalid_xlsx', 'Uploaded file is not a valid .xlsx ZIP package.');
  }

  const ab = xlsxBytes.buffer.slice(xlsxBytes.byteOffset, xlsxBytes.byteOffset + xlsxBytes.byteLength);
  const view = new DataView(ab);
  const decoder = new TextDecoder('utf-8');

  let eocdOffset = -1;
  const minEocd = Math.max(0, ab.byteLength - 65558);
  for (let p = ab.byteLength - 22; p >= minEocd; p -= 1) {
    if (view.getUint32(p, true) === 0x06054b50) {
      eocdOffset = p;
      break;
    }
  }

  const rawEntries = new Map();
  let entryCount = 0;

  if (eocdOffset >= 0) {
    const cdEntries = view.getUint16(eocdOffset + 10, true);
    let cdPos = view.getUint32(eocdOffset + 16, true);
    if (cdEntries > MAX_ZIP_ENTRIES) {
      return makeWorkbookError(400, 'too_many_zip_entries', 'Workbook ZIP archive contains too many entries.');
    }
    for (let i = 0; i < cdEntries && cdPos + 46 <= ab.byteLength; i += 1) {
      if (view.getUint32(cdPos, true) !== 0x02014b50) break;
      entryCount += 1;
      const method = view.getUint16(cdPos + 10, true);
      const compSize = view.getUint32(cdPos + 20, true);
      const uncompSize = view.getUint32(cdPos + 24, true);
      const nameLen = view.getUint16(cdPos + 28, true);
      const extraLen = view.getUint16(cdPos + 30, true);
      const commentLen = view.getUint16(cdPos + 32, true);
      const localHdrOff = view.getUint32(cdPos + 42, true);
      if (cdPos + 46 + nameLen > ab.byteLength) break;
      const entryName = normalizeZipPath(decoder.decode(xlsxBytes.subarray(cdPos + 46, cdPos + 46 + nameLen)));
      if (/vbaProject\.bin$/i.test(entryName) || /^EncryptionInfo$/i.test(entryName)) {
        return makeWorkbookError(400, 'unsupported_xlsx', 'Macro-enabled or encrypted workbooks are not accepted.');
      }
      if (uncompSize > MAX_XLSX_UNCOMPRESSED_BYTES) {
        return makeWorkbookError(413, 'zip_bomb', 'Workbook uncompressed XML exceeds 12 MB limit.');
      }
      if (localHdrOff + 30 <= ab.byteLength && view.getUint32(localHdrOff, true) === 0x04034b50) {
        const lNameLen = view.getUint16(localHdrOff + 26, true);
        const lExtraLen = view.getUint16(localHdrOff + 28, true);
        const dataStart = localHdrOff + 30 + lNameLen + lExtraLen;
        if (compSize >= 0 && dataStart + compSize <= ab.byteLength) {
          rawEntries.set(entryName, { method, slice: xlsxBytes.subarray(dataStart, dataStart + compSize) });
        }
      }
      cdPos += 46 + nameLen + extraLen + commentLen;
    }
  } else {
    let offset = 0;
    while (offset + 30 <= ab.byteLength) {
      if (view.getUint32(offset, true) !== 0x04034b50) break;
      entryCount += 1;
      if (entryCount > MAX_ZIP_ENTRIES) {
        return makeWorkbookError(400, 'too_many_zip_entries', 'Workbook ZIP archive contains too many entries.');
      }
      const flag = view.getUint16(offset + 6, true);
      const method = view.getUint16(offset + 8, true);
      const compSize = view.getUint32(offset + 18, true);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);
      const dataStart = offset + 30 + nameLen + extraLen;
      if ((flag & 0x08) !== 0 || compSize === 0xFFFFFFFF || dataStart + compSize > ab.byteLength) break;
      const entryName = normalizeZipPath(decoder.decode(xlsxBytes.subarray(offset + 30, offset + 30 + nameLen)));
      if (/vbaProject\.bin$/i.test(entryName) || /^EncryptionInfo$/i.test(entryName)) {
        return makeWorkbookError(400, 'unsupported_xlsx', 'Macro-enabled or encrypted workbooks are not accepted.');
      }
      rawEntries.set(entryName, { method, slice: xlsxBytes.subarray(dataStart, dataStart + compSize) });
      offset = dataStart + compSize;
    }
  }

  if (!rawEntries.has('xl/workbook.xml')) {
    return makeWorkbookError(400, 'invalid_xlsx', 'Workbook is missing xl/workbook.xml.');
  }

  let remainingBudget = MAX_XLSX_UNCOMPRESSED_BYTES;
  const readXmlEntry = async (entryPath) => {
    const rec = rawEntries.get(entryPath);
    if (!rec) return '';
    const raw = await decodeZipSliceBytes(rec.slice, rec.method, remainingBudget);
    remainingBudget -= raw.byteLength;
    const txt = decoder.decode(raw);
    if (DANGEROUS_XML_RE.test(txt)) {
      throw makeWorkbookError(400, 'unsafe_xml', 'Workbook XML contains disallowed DOCTYPE or ENTITY declarations.');
    }
    return txt;
  };

  try {
    const wbXml = await readXmlEntry('xl/workbook.xml');
    const relsXml = await readXmlEntry('xl/_rels/workbook.xml.rels');
    const sstXml = await readXmlEntry('xl/sharedStrings.xml');

    const relTargetById = new Map();
    const relRe = /<Relationship\b([^>]*?)\/?>(?:<\/Relationship>)?/g;
    let rm;
    while ((rm = relRe.exec(relsXml))) {
      const attrs = parseAttrMap(rm[1]);
      if (attrs.Id && attrs.Target) {
        let tgt = String(attrs.Target).trim();
        if (tgt.startsWith('/')) tgt = tgt.slice(1);
        else if (!tgt.startsWith('xl/')) tgt = 'xl/' + tgt;
        relTargetById.set(attrs.Id, normalizeZipPath(tgt));
      }
    }

    const sheetSpecs = [];
    const shRe = /<sheet\b([^>]*?)\/?>(?:<\/sheet>)?/g;
    let sm;
    while ((sm = shRe.exec(wbXml))) {
      const attrs = parseAttrMap(sm[1]);
      const name = String(attrs.name || '').trim();
      const rid = String(attrs['r:id'] || '').trim();
      const target = relTargetById.get(rid) || '';
      if (name && target) sheetSpecs.push({ name, target });
    }
    if (!sheetSpecs.length) {
      return makeWorkbookError(400, 'invalid_xlsx', 'Workbook contains no readable worksheets.');
    }

    const sharedStrings = sstXml ? parseSharedStringsXml(sstXml) : [];
    const sheets = {};
    for (const sp of sheetSpecs) {
      const sXml = await readXmlEntry(sp.target);
      if (!sXml) continue;
      const rows = parseWorksheetXml(sp.name, sXml, sharedStrings);
      if (!rows.length) {
        sheets[sp.name] = { headers: [], rows: [] };
        continue;
      }
      const headers = rows[0].map(h => String(h == null ? '' : h).trim());
      sheets[sp.name] = { headers, rows: rows.slice(1) };
    }
    return { ok: true, sheets };
  } catch (err) {
    if (err && err.ok === false && err.status) return err;
    return makeWorkbookError(400, 'invalid_xlsx', (err && err.message) || 'Unable to unpack .xlsx workbook.');
  }
}

function findSheetByName(sheets, targetName) {
  const want = String(targetName || '').trim().toLowerCase();
  for (const [name, obj] of Object.entries(sheets || {})) {
    if (name.trim().toLowerCase() === want) return { name, ...obj };
  }
  return null;
}

function makeHeaderLookup(headers) {
  const map = new Map();
  (headers || []).forEach((h, idx) => {
    const key = String(h || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (key && !map.has(key)) map.set(key, idx);
  });
  return (row, ...candidates) => {
    for (const c of candidates) {
      const idx = map.get(String(c || '').trim().toLowerCase().replace(/\s+/g, ' '));
      if (idx !== undefined && idx < row.length) return row[idx];
    }
    return '';
  };
}

function normText(v) {
  return String(v == null ? '' : v).trim();
}

function normPeriod(raw, sheetTitle, rowNum) {
  if (raw === null || raw === undefined) {
    throw makeWorkbookError(422, 'invalid_period', `Missing period in sheet '${sheetTitle}' row ${rowNum}.`);
  }
  const s = String(raw).trim();
  if (!s) {
    throw makeWorkbookError(422, 'invalid_period', `Missing period in sheet '${sheetTitle}' row ${rowNum}.`);
  }
  if (/^\d{4}-\d{2}$/.test(s)) {
    const mo = Number(s.slice(5, 7));
    if (mo >= 1 && mo <= 12) return s;
  }
  if (/^\d{4}-H[12]$/i.test(s)) {
    return s.toUpperCase();
  }
  const isoMatch = s.match(/^(\d{4})-(\d{2})-\d{2}/);
  if (isoMatch) {
    const mo = Number(isoMatch[2]);
    if (mo >= 1 && mo <= 12) return `${isoMatch[1]}-${isoMatch[2]}`;
  }
  const monYrMatch = s.match(/^([A-Za-z]+)[\s-]+(\d{4})$/);
  if (monYrMatch) {
    const mNum = MONTH_MAP[monYrMatch[1].toLowerCase()];
    if (mNum) return `${monYrMatch[2]}-${String(mNum).padStart(2, '0')}`;
  }
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (serial >= 35000 && serial <= 75000) {
      const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000);
      return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
    }
  }
  throw makeWorkbookError(422, 'invalid_period', `Invalid period '${s}' in sheet '${sheetTitle}' row ${rowNum}.`);
}

function parseStrictNum(raw, sheetTitle, rowNum, colName) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s === '-') return { blank: true, val: 0 };
  if (FORMULA_ERROR_RE.test(s)) {
    throw makeWorkbookError(422, 'formula_error', `Formula error '${s}' in sheet '${sheetTitle}' row ${rowNum} (${colName}).`);
  }
  let clean = s.replace(/,/g, '');
  let neg = false;
  if (clean.startsWith('(') && clean.endsWith(')') && clean.length >= 3) {
    clean = clean.slice(1, -1).trim();
    if (!clean || clean.startsWith('+') || clean.startsWith('-')) {
      throw makeWorkbookError(422, 'invalid_number', `Invalid numeric value '${s}' in sheet '${sheetTitle}' row ${rowNum} (${colName}).`);
    }
    neg = true;
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(clean)) {
    throw makeWorkbookError(422, 'invalid_number', `Non-numeric value '${s}' in sheet '${sheetTitle}' row ${rowNum} (${colName}).`);
  }
  const n = Number(clean);
  if (!Number.isFinite(n)) {
    throw makeWorkbookError(422, 'invalid_number', `Invalid number '${s}' in sheet '${sheetTitle}' row ${rowNum} (${colName}).`);
  }
  return { blank: false, val: neg ? -n : n };
}

function roundToDec(val, decimals) {
  const factor = Math.pow(10, decimals);
  return Math.round((Number(val || 0) + Number.EPSILON) * factor) / factor;
}

function lastDayOfMonth(ym) {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return '';
  const yr = Number(m[1]);
  const mo = Number(m[2]);
  const dt = new Date(Date.UTC(yr, mo, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function buildSnapshotFromWorkbookSheets(sheets, baseDoc, currentDoc, allowedEntities) {
  if (!baseDoc || typeof baseDoc !== 'object') {
    return makeWorkbookError(404, 'missing_baseline', 'Workspace baseline snapshot is missing.');
  }
  const allowList = Array.isArray(allowedEntities) ? allowedEntities : [];
  if (!allowList.length) {
    return makeWorkbookError(403, 'forbidden_scope', 'Seat has no entity access to upload workbooks.');
  }
  const allowAll = allowList.includes('*');
  const allowedSet = new Set(allowList);

  const curDoc = (currentDoc && typeof currentDoc === 'object') ? currentDoc : baseDoc;
  const entities = Array.isArray(baseDoc.entities) ? baseDoc.entities : [];
  const validEntityKeys = new Set(entities.map(e => String(e.key || '').trim()).filter(Boolean));
  const entityByKey = new Map(entities.map(e => [String(e.key || '').trim(), e]));
  const countryToEntity = new Map();
  for (const e of entities) {
    const cc = String(e.country || '').trim().toUpperCase();
    if (cc && cc !== 'ALL' && !countryToEntity.has(cc)) countryToEntity.set(cc, String(e.key || '').trim());
  }

  const currencyMeta = baseDoc.currencyMeta || {};
  const decimalsFor = (curr) => {
    const cm = currencyMeta[curr];
    return cm && cm.decimals != null ? Number(cm.decimals) : 2;
  };
  const rCurr = (val, curr) => roundToDec(val, decimalsFor(curr));
  const toUsd2 = (val, curr) => {
    const cm = currencyMeta[curr] || { toUsd: 1 };
    return Math.round(Number(val || 0) * Number(cm.toUsd || 1) * 100) / 100;
  };
  const defaultCurrFor = (entityKey, country) => {
    const ent = entityByKey.get(entityKey);
    if (ent && ent.defaultCurrency) return String(ent.defaultCurrency);
    const byCountry = country ? entityByKey.get(countryToEntity.get(country) || '') : null;
    if (byCountry && byCountry.defaultCurrency) return String(byCountry.defaultCurrency);
    return 'USD';
  };
  const enforceEntityWrite = (entityKey, sheetTitle, rowNum) => {
    if (!entityKey || !validEntityKeys.has(entityKey)) {
      throw makeWorkbookError(422, 'unknown_entity', `Unknown entity '${entityKey}' in sheet '${sheetTitle}' row ${rowNum}.`);
    }
    if (!allowAll && !allowedSet.has(entityKey)) {
      throw makeWorkbookError(403, 'forbidden_entity', `Sheet '${sheetTitle}' row ${rowNum} targets an entity outside your seat permissions.`);
    }
  };

  try {
    // 1. Stores & Coordinates (optional; merged onto baseline stores)
    const baseStores = Array.isArray(baseDoc.stores) ? baseDoc.stores : [];
    const curStores = Array.isArray(curDoc.stores) ? curDoc.stores : baseStores;
    const baseStoreById = new Map(baseStores.map(s => [String(s.site_id || '').trim(), s]));
    let mergedStores = curStores.map(s => ({ ...s }));
    const storesSheet = findSheetByName(sheets, 'Stores & Coordinates');
    if (storesSheet && storesSheet.rows.length) {
      const getS = makeHeaderLookup(storesSheet.headers);
      const nextById = new Map(mergedStores.map(s => [String(s.site_id || '').trim(), { ...s }]));
      const replacedEntities = new Set();
      const uploadedStores = [];
      for (let i = 0; i < storesSheet.rows.length; i += 1) {
        const row = storesSheet.rows[i];
        if (row.every(c => !normText(c))) continue;
        const rowNum = i + 2;
        const siteId = normText(getS(row, 'Site ID', 'site_id'));
        const country = normText(getS(row, 'Country', 'country')).toUpperCase();
        const entityKey = normText(getS(row, 'Entity Key', 'Entity', 'entity_key')) || countryToEntity.get(country) || '';
        if (!siteId) {
          throw makeWorkbookError(422, 'missing_site_id', `Missing Site ID in 'Stores & Coordinates' row ${rowNum}.`);
        }
        enforceEntityWrite(entityKey, 'Stores & Coordinates', rowNum);
        const latParsed = parseStrictNum(getS(row, 'Latitude', 'lat'), 'Stores & Coordinates', rowNum, 'Latitude');
        const lngParsed = parseStrictNum(getS(row, 'Longitude', 'lng'), 'Stores & Coordinates', rowNum, 'Longitude');
        if (
          latParsed.blank || lngParsed.blank ||
          latParsed.val < -90 || latParsed.val > 90 ||
          lngParsed.val < -180 || lngParsed.val > 180 ||
          (Math.abs(latParsed.val) < 0.0001 && Math.abs(lngParsed.val) < 0.0001)
        ) {
          throw makeWorkbookError(422, 'invalid_coords', `Invalid coordinates in 'Stores & Coordinates' row ${rowNum}.`);
        }
        const baseSt = baseStoreById.get(siteId) || nextById.get(siteId) || {};
        const nameEn = normText(getS(row, 'Store Name (EN)', 'Store Name', 'name_en')) || baseSt.name_en || siteId;
        const nameAr = normText(getS(row, 'Store Name (AR)', 'name_ar')) || baseSt.name_ar || nameEn;
        const lat = Math.round(latParsed.val * 1e6) / 1e6;
        const lng = Math.round(lngParsed.val * 1e6) / 1e6;
        const mapsUrl = normText(getS(row, 'Google Maps Link', 'google_maps_url'))
          || `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
        replacedEntities.add(entityKey);
        uploadedStores.push({
          ...baseSt,
          site_id: siteId,
          country: country || baseSt.country || '',
          entity_key: entityKey,
          name_en: nameEn,
          name_ar: nameAr,
          format: normText(getS(row, 'Format', 'format')) || baseSt.format || '',
          status: normText(getS(row, 'Status', 'status')) || baseSt.status || 'Active',
          opening_date: normText(getS(row, 'Opening Date', 'opening_date')) || baseSt.opening_date || '',
          lat,
          lng,
          address_en: normText(getS(row, 'Address (EN)', 'address_en')) || baseSt.address_en || '',
          address_ar: normText(getS(row, 'Address (AR)', 'address_ar')) || baseSt.address_ar || '',
          aliases: Array.isArray(baseSt.aliases) ? baseSt.aliases.slice() : [nameEn],
          google_maps_url: mapsUrl,
        });
      }
      if (allowAll) {
        mergedStores = uploadedStores;
      } else {
        const keptOutOfScope = mergedStores.filter(s => !replacedEntities.has(String(s.entity_key || '').trim()));
        mergedStores = keptOutOfScope.concat(uploadedStores);
      }
    }

    const storeMap = new Map();
    const storeByAlias = new Map();
    for (const st of mergedStores) {
      const sid = String(st.site_id || '').trim();
      if (!sid) continue;
      storeMap.set(sid, st);
      storeByAlias.set(sid.toLowerCase(), st);
      if (st.name_en) storeByAlias.set(String(st.name_en).trim().toLowerCase(), st);
      if (st.name_ar) storeByAlias.set(String(st.name_ar).trim(), st);
      if (Array.isArray(st.aliases)) {
        for (const al of st.aliases) {
          if (al) storeByAlias.set(String(al).trim().toLowerCase(), st);
        }
      }
    }

    // 2. Monthly Store P&L (required)
    const pnlSheet = findSheetByName(sheets, 'Monthly Store P&L');
    if (!pnlSheet || !pnlSheet.rows.length) {
      return makeWorkbookError(400, 'missing_sheet', "Required sheet 'Monthly Store P&L' is missing or empty.");
    }
    const getP = makeHeaderLookup(pnlSheet.headers);
    const uploadedStorePnl = [];
    const uploadedConsPnl = [];
    const touchedEntities = new Set();

    for (let i = 0; i < pnlSheet.rows.length; i += 1) {
      const row = pnlSheet.rows[i];
      if (row.every(c => !normText(c))) continue;
      const rowNum = i + 2;
      const siteIdRaw = normText(getP(row, 'Site ID', 'site_id'));
      const storeNameRaw = normText(getP(row, 'Store', 'Store Name', 'store_name'));
      const knownStore = storeMap.get(siteIdRaw) || storeByAlias.get(storeNameRaw.toLowerCase()) || null;
      const countryRaw = normText(getP(row, 'Country', 'country')).toUpperCase() || (knownStore ? String(knownStore.country || '').toUpperCase() : '');
      const entityKey = normText(getP(row, 'Entity', 'Entity Key', 'entity_key'))
        || (knownStore ? String(knownStore.entity_key || '') : '')
        || countryToEntity.get(countryRaw)
        || '';
      enforceEntityWrite(entityKey, 'Monthly Store P&L', rowNum);
      touchedEntities.add(entityKey);

      const curr = normText(getP(row, 'Currency', 'currency')).toUpperCase() || defaultCurrFor(entityKey, countryRaw);
      const period = normPeriod(getP(row, 'Period', 'period'), 'Monthly Store P&L', rowNum);
      const isRollup = period.endsWith('-H1');
      const yearRaw = parseStrictNum(getP(row, 'Year', 'year'), 'Monthly Store P&L', rowNum, 'Year');
      const monthRaw = parseStrictNum(getP(row, 'Month', 'month'), 'Monthly Store P&L', rowNum, 'Month');
      const year = !yearRaw.blank ? Math.round(yearRaw.val) : Number(period.slice(0, 4));
      const month = !monthRaw.blank ? Math.round(monthRaw.val) : (isRollup ? 0 : Number(period.slice(5, 7)));

      const nCol = (label, ...alts) => parseStrictNum(getP(row, label, ...alts), 'Monthly Store P&L', rowNum, label);
      const budgetSales = rCurr(nCol('Budget Sales', 'budget_sales').val, curr);
      const sales = rCurr(nCol('Sales', 'sales').val, curr);
      const foodCost = rCurr(nCol('Food Cost', 'food_cost').val, curr);
      const packaging = rCurr(nCol('Packaging', 'packaging').val, curr);
      const waste = rCurr(nCol('Waste', 'waste').val, curr);
      const royalty = rCurr(nCol('Royalty', 'royalty').val, curr);
      const gpCell = nCol('Gross Profit', 'gross_profit');
      const directLabor = rCurr(nCol('Direct Labor', 'direct_labor').val, curr);
      const outsourcedLabor = rCurr(nCol('Outsourced Labor', 'outsourced_labor').val, curr);
      const totalStaffCell = nCol('Total Staff Cost', 'total_staff_cost');
      const totalStaffCost = totalStaffCell.blank ? rCurr(directLabor + outsourcedLabor, curr) : rCurr(totalStaffCell.val, curr);
      const aggregatorFees = rCurr(nCol('Aggregator Fees', 'aggregator_fees').val, curr);
      const deliveryCallCenter = rCurr(nCol('Delivery & Call Center', 'delivery_call_center').val, curr);
      const rent = rCurr(nCol('Rent', 'rent').val, curr);
      const utilities = rCurr(nCol('Utilities', 'utilities').val, curr);
      const generatorCost = rCurr(nCol('Generator Cost', 'generator_cost').val, curr);
      const marketing = rCurr(nCol('Marketing', 'marketing').val, curr);
      const maintenance = rCurr(nCol('Maintenance', 'maintenance').val, curr);
      const commissaryWarehouse = rCurr(nCol('Commissary & Warehouse', 'commissary_warehouse').val, curr);
      const otherOpex = rCurr(nCol('Other Opex', 'other_opex').val, curr);
      const otherIncome = rCurr(nCol('Other Income', 'other_income').val, curr);
      const ebCell = nCol('Store EBITDA', 'store_ebitda');
      const depreciation = rCurr(nCol('Depreciation', 'depreciation').val, curr);
      const npCell = nCol('Store Net Contribution', 'store_net_contrib');

      const gpCalc = rCurr(sales - foodCost - packaging - royalty, curr);
      const grossProfit = gpCell.blank ? gpCalc : rCurr(gpCell.val, curr);
      if (!gpCell.blank && Math.abs(gpCalc - grossProfit) > 0.05) {
        throw makeWorkbookError(
          422,
          'tie_out_mismatch',
          `Gross Profit mismatch in 'Monthly Store P&L' row ${rowNum} (${siteIdRaw || storeNameRaw} ${period}): expected ${gpCalc}, found ${grossProfit}.`
        );
      }
      const opexSum = totalStaffCost + aggregatorFees + deliveryCallCenter + rent + utilities
        + generatorCost + marketing + maintenance + commissaryWarehouse + otherOpex + waste;
      const ebCalc = rCurr(grossProfit - opexSum + otherIncome, curr);
      const storeEbitda = ebCell.blank ? ebCalc : rCurr(ebCell.val, curr);
      if (!ebCell.blank && Math.abs(ebCalc - storeEbitda) > 0.05) {
        throw makeWorkbookError(
          422,
          'tie_out_mismatch',
          `Store EBITDA mismatch in 'Monthly Store P&L' row ${rowNum} (${siteIdRaw || storeNameRaw} ${period}): expected ${ebCalc}, found ${storeEbitda}.`
        );
      }
      const npCalc = rCurr(storeEbitda - depreciation, curr);
      const storeNetContrib = npCell.blank ? npCalc : rCurr(npCell.val, curr);
      if (!npCell.blank && Math.abs(npCalc - storeNetContrib) > 0.05) {
        throw makeWorkbookError(
          422,
          'tie_out_mismatch',
          `Store Net Contribution mismatch in 'Monthly Store P&L' row ${rowNum} (${siteIdRaw || storeNameRaw} ${period}): expected ${npCalc}, found ${storeNetContrib}.`
        );
      }

      const isCons = !knownStore && (/_consolidated$/i.test(siteIdRaw) || /consolidated/i.test(storeNameRaw));
      if (!knownStore && !isCons) {
        throw makeWorkbookError(
          422,
          'unknown_site',
          `Unknown Site ID '${siteIdRaw || storeNameRaw}' in 'Monthly Store P&L' row ${rowNum}.`
        );
      }

      const rec = {
        country: countryRaw,
        entity_key: entityKey,
        currency: curr,
        period,
        year,
        month,
        site_id: isCons ? siteIdRaw : knownStore.site_id,
        store_name: isCons ? (storeNameRaw || siteIdRaw) : knownStore.name_en,
        budget_sales: budgetSales,
        sales,
        food_cost: foodCost,
        packaging,
        waste,
        royalty,
        gross_profit: grossProfit,
        direct_labor: directLabor,
        outsourced_labor: outsourcedLabor,
        total_staff_cost: totalStaffCost,
        aggregator_fees: aggregatorFees,
        delivery_call_center: deliveryCallCenter,
        rent,
        utilities,
        generator_cost: generatorCost,
        marketing,
        maintenance,
        commissary_warehouse: commissaryWarehouse,
        other_opex: otherOpex,
        other_income: otherIncome,
        store_ebitda: storeEbitda,
        depreciation,
        store_net_contrib: storeNetContrib,
        sales_usd: toUsd2(sales, curr),
        store_ebitda_usd: toUsd2(storeEbitda, curr),
        store_net_contrib_usd: toUsd2(storeNetContrib, curr),
        source_file: normText(getP(row, 'Source File', 'source_file')) || 'Uploaded Workbook',
      };
      if (isCons) uploadedConsPnl.push(rec);
      else uploadedStorePnl.push(rec);
    }

    if (!uploadedStorePnl.length && !uploadedConsPnl.length) {
      return makeWorkbookError(400, 'empty_pnl', "Sheet 'Monthly Store P&L' has no data rows.");
    }

    // Merge Store P&L and Consolidated P&L respecting partial-entity seat scoping
    const consKey = Object.keys(baseDoc).find(k => /ConsolidatedMonthly$/i.test(k) && Array.isArray(baseDoc[k])) || 'consolidatedMonthly';
    const mergeEntityScoped = (existingArr, uploadedArr, hasSheetData) => {
      if (!hasSheetData) return Array.isArray(existingArr) ? existingArr.slice() : [];
      if (allowAll) return uploadedArr;
      const kept = (Array.isArray(existingArr) ? existingArr : []).filter(r => !touchedEntities.has(String(r.entity_key || '').trim()));
      return kept.concat(uploadedArr);
    };

    const nextStorePnl = mergeEntityScoped(curDoc.monthlyStorePnl, uploadedStorePnl, true);
    const nextConsPnl = mergeEntityScoped(curDoc[consKey], uploadedConsPnl, true);

    // 3. Above Store & HQ (optional)
    const abSheet = findSheetByName(sheets, 'Above Store & HQ');
    const uploadedAbove = [];
    const abTouched = new Set();
    if (abSheet && abSheet.rows.length) {
      const getA = makeHeaderLookup(abSheet.headers);
      for (let i = 0; i < abSheet.rows.length; i += 1) {
        const row = abSheet.rows[i];
        if (row.every(c => !normText(c))) continue;
        const rowNum = i + 2;
        const country = normText(getA(row, 'Country', 'country')).toUpperCase();
        const entityKey = normText(getA(row, 'Entity', 'Entity Key', 'entity_key')) || countryToEntity.get(country) || '';
        enforceEntityWrite(entityKey, 'Above Store & HQ', rowNum);
        abTouched.add(entityKey);
        const curr = normText(getA(row, 'Currency', 'currency')).toUpperCase() || defaultCurrFor(entityKey, country);
        const period = normPeriod(getA(row, 'Period', 'period'), 'Above Store & HQ', rowNum);
        const dept = normText(getA(row, 'Department', 'department'));
        const staffCost = rCurr(parseStrictNum(getA(row, 'Staff Cost', 'staff_cost'), 'Above Store & HQ', rowNum, 'Staff Cost').val, curr);
        const otherDeptCost = rCurr(parseStrictNum(getA(row, 'Other Dept Cost', 'other_dept_cost'), 'Above Store & HQ', rowNum, 'Other Dept Cost').val, curr);
        const totCell = parseStrictNum(getA(row, 'Total Dept Cost', 'total_dept_cost'), 'Above Store & HQ', rowNum, 'Total Dept Cost');
        const totalDeptCost = totCell.blank ? rCurr(staffCost + otherDeptCost, curr) : rCurr(totCell.val, curr);
        const finCharges = rCurr(parseStrictNum(getA(row, 'Finance & Bank Charges', 'finance_and_bank_charges'), 'Above Store & HQ', rowNum, 'Finance & Bank Charges').val, curr);
        const otherIncExp = rCurr(parseStrictNum(getA(row, 'Other Income / Expense', 'other_income_expense'), 'Above Store & HQ', rowNum, 'Other Income / Expense').val, curr);
        const coEbitda = rCurr(parseStrictNum(getA(row, 'Company EBITDA', 'company_ebitda'), 'Above Store & HQ', rowNum, 'Company EBITDA').val, curr);
        const coNet = rCurr(parseStrictNum(getA(row, 'Company Net Profit', 'company_net_profit'), 'Above Store & HQ', rowNum, 'Company Net Profit').val, curr);
        const isRollup = period.endsWith('-H1') || /\bytd\b|pre-opening/i.test(dept);
        uploadedAbove.push({
          country,
          entity_key: entityKey,
          currency: curr,
          period,
          department: dept,
          staff_cost: staffCost,
          other_dept_cost: otherDeptCost,
          total_dept_cost: totalDeptCost,
          finance_and_bank_charges: finCharges,
          other_income_expense: otherIncExp,
          company_ebitda: coEbitda,
          company_net_profit: coNet,
          total_dept_cost_usd: toUsd2(totalDeptCost, curr),
          company_net_profit_usd: toUsd2(coNet, curr),
          is_ytd_rollup: isRollup,
          source_file: normText(getA(row, 'Source File', 'source_file')) || 'Uploaded Workbook',
        });
      }
    }
    const nextAbove = (abSheet && abSheet.rows.length)
      ? (allowAll
        ? uploadedAbove
        : (Array.isArray(curDoc.aboveStoreMonthly) ? curDoc.aboveStoreMonthly : []).filter(r => !abTouched.has(String(r.entity_key || '').trim())).concat(uploadedAbove))
      : (Array.isArray(curDoc.aboveStoreMonthly) ? curDoc.aboveStoreMonthly.slice() : []);

    // 4. Rebuild entityMonthlySummary deterministically from nextStorePnl + nextConsPnl + nextAbove
    const PNL_SUM_KEYS = [
      'budget_sales', 'sales', 'food_cost', 'packaging', 'waste', 'royalty', 'gross_profit',
      'direct_labor', 'outsourced_labor', 'total_staff_cost', 'aggregator_fees', 'delivery_call_center',
      'rent', 'utilities', 'generator_cost', 'marketing', 'maintenance', 'commissary_warehouse',
      'other_opex', 'other_income', 'store_ebitda', 'depreciation', 'store_net_contrib',
    ];
    const stByEp = new Map();
    const consByEp = new Map();
    const abByEp = new Map();
    const epMeta = new Map();
    const regEp = (ek, period, country, curr) => {
      const ep = `${ek}|${period}`;
      if (!epMeta.has(ep)) epMeta.set(ep, { ek, period, country, curr });
      return ep;
    };
    for (const r of nextStorePnl) {
      const ep = regEp(r.entity_key, r.period, r.country, r.currency);
      const arr = stByEp.get(ep) || [];
      arr.push(r);
      stByEp.set(ep, arr);
    }
    for (const r of nextConsPnl) {
      const ep = regEp(r.entity_key, r.period, r.country, r.currency);
      consByEp.set(ep, r);
    }
    for (const r of nextAbove) {
      const ep = regEp(r.entity_key, r.period, r.country, r.currency);
      const arr = abByEp.get(ep) || [];
      arr.push(r);
      abByEp.set(ep, arr);
    }

    const nextEntityMonthly = [];
    for (const ep of Array.from(epMeta.keys()).sort()) {
      const meta = epMeta.get(ep);
      const stRows = stByEp.get(ep) || [];
      const consRow = consByEp.get(ep) || null;
      const abRows = abByEp.get(ep) || [];
      const curr = (consRow && consRow.currency) || (stRows[0] && stRows[0].currency) || (abRows[0] && abRows[0].currency) || meta.curr || defaultCurrFor(meta.ek, meta.country);
      const country = (consRow && consRow.country) || (stRows[0] && stRows[0].country) || (abRows[0] && abRows[0].country) || meta.country || '';
      const isRollup = meta.period.endsWith('-H1') || abRows.some(a => Boolean(a.is_ytd_rollup));
      const yr = Number(meta.period.slice(0, 4)) || 0;
      const mo = isRollup ? 0 : (Number(meta.period.slice(5, 7)) || 0);

      const sumMetrics = {};
      for (const k of PNL_SUM_KEYS) {
        if (consRow) sumMetrics[k] = rCurr(consRow[k] || 0, curr);
        else sumMetrics[k] = rCurr(stRows.reduce((acc, r) => acc + Number(r[k] || 0), 0), curr);
      }

      const hqStaff = rCurr(abRows.reduce((acc, r) => acc + Number(r.staff_cost || 0), 0), curr);
      const hqOther = rCurr(abRows.reduce((acc, r) => acc + Number(r.other_dept_cost || 0), 0), curr);
      const hqBurn = rCurr(abRows.reduce((acc, r) => acc + Number(r.total_dept_cost || 0), 0), curr);
      const finChg = rCurr(abRows.reduce((acc, r) => acc + Number(r.finance_and_bank_charges || 0), 0), curr);
      const adjVal = rCurr(abRows.reduce((acc, r) => acc + Number(r.other_income_expense || 0), 0), curr);
      const abNpSum = abRows.reduce((acc, r) => acc + Number(r.company_net_profit || 0), 0);
      const abEbSum = abRows.reduce((acc, r) => acc + Number(r.company_ebitda || 0), 0);

      const stNet = sumMetrics.store_net_contrib;
      const stEb = sumMetrics.store_ebitda;
      const embedsStore = Boolean(consRow) || (
        abRows.length === 1 &&
        Math.abs(stNet) > 1.0 &&
        Math.abs(abNpSum - (stNet - abRows[0].total_dept_cost - abRows[0].finance_and_bank_charges + abRows[0].other_income_expense))
          < Math.abs(abNpSum - (-abRows[0].total_dept_cost - abRows[0].finance_and_bank_charges + abRows[0].other_income_expense))
      );

      let companyNetProfit;
      let companyEbitda;
      let aboveStoreNet;
      if (embedsStore) {
        companyNetProfit = abRows.length ? rCurr(abNpSum, curr) : stNet;
        companyEbitda = abRows.length ? rCurr(abEbSum, curr) : stEb;
        aboveStoreNet = rCurr(companyNetProfit - stNet, curr);
      } else {
        aboveStoreNet = rCurr(abNpSum, curr);
        companyNetProfit = rCurr(stNet + aboveStoreNet, curr);
        companyEbitda = rCurr(stEb + abEbSum, curr);
      }

      nextEntityMonthly.push({
        entity_key: meta.ek,
        country,
        currency: curr,
        period: meta.period,
        year: yr,
        month: mo,
        is_ytd_rollup: isRollup,
        ...sumMetrics,
        hq_staff_cost: hqStaff,
        hq_other_cost: hqOther,
        hq_total_burn: hqBurn,
        finance_and_bank_charges: finChg,
        partner_and_other_adj: adjVal,
        above_store_net: aboveStoreNet,
        company_ebitda: companyEbitda,
        company_net_profit: companyNetProfit,
      });
    }

    // 5. Channel & Aggregators (optional)
    const chSheet = findSheetByName(sheets, 'Channel & Aggregators');
    let nextChMix = Array.isArray(curDoc.channelMixMonthly) ? curDoc.channelMixMonthly.slice() : [];
    let nextChPnl = Array.isArray(curDoc.channelPnlSummaries) ? curDoc.channelPnlSummaries.slice() : [];
    if (chSheet && chSheet.rows.length) {
      const getC = makeHeaderLookup(chSheet.headers);
      const upMix = [];
      const upPnl = [];
      const chTouched = new Set();
      const baseCpnlMap = new Map();
      for (const r of (Array.isArray(baseDoc.channelPnlSummaries) ? baseDoc.channelPnlSummaries : [])) {
        baseCpnlMap.set(`${r.entity_key}|${r.period}|${r.channel}`, r);
      }
      for (let i = 0; i < chSheet.rows.length; i += 1) {
        const row = chSheet.rows[i];
        if (row.every(c => !normText(c))) continue;
        const rowNum = i + 2;
        const country = normText(getC(row, 'Country', 'country')).toUpperCase();
        const scopeLabel = normText(getC(row, 'Store / Scope', 'Store', 'Scope', 'scope_label'));
        const stMatch = storeByAlias.get(scopeLabel.toLowerCase()) || storeByAlias.get(scopeLabel) || null;
        const entityKey = normText(getC(row, 'Entity', 'Entity Key', 'entity_key'))
          || (stMatch ? String(stMatch.entity_key || '') : '')
          || countryToEntity.get(country)
          || '';
        enforceEntityWrite(entityKey, 'Channel & Aggregators', rowNum);
        chTouched.add(entityKey);
        const curr = normText(getC(row, 'Currency', 'currency')).toUpperCase() || defaultCurrFor(entityKey, country);
        const period = normPeriod(getC(row, 'Period', 'period'), 'Channel & Aggregators', rowNum);
        const chGroup = normText(getC(row, 'Channel Group', 'channel_group'));
        const channel = normText(getC(row, 'Channel', 'channel'));
        const sales = rCurr(parseStrictNum(getC(row, 'Sales', 'sales'), 'Channel & Aggregators', rowNum, 'Sales').val, curr);
        const shareCell = parseStrictNum(getC(row, 'Share %', 'sales_share_pct'), 'Channel & Aggregators', rowNum, 'Share %');
        const delivAggCell = parseStrictNum(getC(row, 'Delivery & Aggregators', 'delivery_and_aggregators'), 'Channel & Aggregators', rowNum, 'Delivery & Aggregators');
        const stEbitda = rCurr(parseStrictNum(getC(row, 'Store EBITDA', 'store_ebitda'), 'Channel & Aggregators', rowNum, 'Store EBITDA').val, curr);
        const coNet = rCurr(parseStrictNum(getC(row, 'Company Net Profit', 'company_net_profit'), 'Channel & Aggregators', rowNum, 'Company Net Profit').val, curr);

        if (stMatch) {
          upMix.push({
            entity_key: entityKey,
            country: country || stMatch.country || '',
            currency: curr,
            period,
            year: Number(period.slice(0, 4)) || 0,
            site_id: stMatch.site_id,
            store_name: stMatch.name_en,
            channel_group: chGroup || 'Direct',
            channel: channel || 'Other',
            sales,
            _rawShare: shareCell.blank ? null : shareCell.val,
            sales_share_pct: 0,
          });
        } else {
          const baseMatch = baseCpnlMap.get(`${entityKey}|${period}|${channel}`);
          const preserved = (baseMatch && Math.abs(Number(baseMatch.sales || 0) - sales) < 0.05) ? baseMatch : null;
          upPnl.push({
            ...(preserved || {}),
            entity_key: entityKey,
            country,
            currency: curr,
            period,
            scope_label: scopeLabel || period,
            channel: channel || 'Total',
            sales,
            _rawShare: shareCell.blank ? null : shareCell.val,
            sales_share_pct: 0,
            delivery_and_aggregators: !delivAggCell.blank ? rCurr(delivAggCell.val, curr) : (preserved && preserved.delivery_and_aggregators != null ? preserved.delivery_and_aggregators : 0),
            store_ebitda: stEbitda,
            store_ebitda_pct: preserved ? preserved.store_ebitda_pct : (sales ? roundToDec((stEbitda / sales) * 100, 1) : 0),
            company_net_profit: coNet,
            net_margin_pct: preserved ? preserved.net_margin_pct : (sales ? roundToDec((coNet / sales) * 100, 1) : 0),
          });
        }
      }

      const scaleShares = (arr, keyFn) => {
        const groups = new Map();
        for (const r of arr) {
          const k = keyFn(r);
          const list = groups.get(k) || [];
          list.push(r);
          groups.set(k, list);
        }
        for (const list of groups.values()) {
          const nonNull = list.map(x => x._rawShare).filter(v => v !== null);
          const maxAbs = nonNull.length ? Math.max(...nonNull.map(v => Math.abs(v))) : 0;
          const isFraction = nonNull.length > 0 && maxAbs <= 1.0001;
          const totSales = list.reduce((acc, x) => acc + Math.max(0, Number(x.sales || 0)), 0);
          for (const item of list) {
            if (item._rawShare === null) {
              item.sales_share_pct = totSales > 0 ? roundToDec((item.sales / totSales) * 100, 2) : 0;
            } else {
              item.sales_share_pct = roundToDec(isFraction ? item._rawShare * 100 : item._rawShare, 2);
            }
            delete item._rawShare;
          }
        }
      };
      scaleShares(upMix, r => `${r.entity_key}|${r.period}|${r.site_id}`);
      scaleShares(upPnl, r => `${r.entity_key}|${r.period}`);

      if (allowAll) {
        nextChMix = upMix;
        nextChPnl = upPnl;
      } else {
        nextChMix = nextChMix.filter(r => !chTouched.has(String(r.entity_key || '').trim())).concat(upMix);
        nextChPnl = nextChPnl.filter(r => !chTouched.has(String(r.entity_key || '').trim())).concat(upPnl);
      }
    }

    // 6. Store Breakeven (optional)
    const bepSheet = findSheetByName(sheets, 'Store Breakeven');
    let nextBep = Array.isArray(curDoc.storeBreakeven) ? curDoc.storeBreakeven.slice() : [];
    if (bepSheet && bepSheet.rows.length) {
      const getB = makeHeaderLookup(bepSheet.headers);
      const upBep = [];
      const bepTouched = new Set();
      for (let i = 0; i < bepSheet.rows.length; i += 1) {
        const row = bepSheet.rows[i];
        if (row.every(c => !normText(c))) continue;
        const rowNum = i + 2;
        const siteIdRaw = normText(getB(row, 'Site ID', 'site_id'));
        const storeNameRaw = normText(getB(row, 'Store', 'store_name'));
        const stMatch = storeMap.get(siteIdRaw) || storeByAlias.get(storeNameRaw.toLowerCase()) || null;
        const country = normText(getB(row, 'Country', 'country')).toUpperCase() || (stMatch ? String(stMatch.country || '').toUpperCase() : '');
        const entityKey = normText(getB(row, 'Entity', 'Entity Key', 'entity_key'))
          || (stMatch ? String(stMatch.entity_key || '') : '')
          || countryToEntity.get(country)
          || '';
        enforceEntityWrite(entityKey, 'Store Breakeven', rowNum);
        bepTouched.add(entityKey);
        const curr = normText(getB(row, 'Currency', 'currency')).toUpperCase() || defaultCurrFor(entityKey, country);
        const period = normPeriod(getB(row, 'Period', 'period'), 'Store Breakeven', rowNum);
        const monthlySales = rCurr(parseStrictNum(getB(row, 'Monthly Sales', 'monthly_sales'), 'Store Breakeven', rowNum, 'Monthly Sales').val, curr);
        const storeEbitda = rCurr(parseStrictNum(getB(row, 'Store EBITDA', 'store_ebitda'), 'Store Breakeven', rowNum, 'Store EBITDA').val, curr);
        const storeNetProfit = rCurr(parseStrictNum(getB(row, 'Store Net Profit', 'store_net_profit'), 'Store Breakeven', rowNum, 'Store Net Profit').val, curr);
        const ads = rCurr(parseStrictNum(getB(row, 'ADS (Daily Sales)', 'ADS', 'ads'), 'Store Breakeven', rowNum, 'ADS (Daily Sales)').val, curr);
        const cashBep = rCurr(parseStrictNum(getB(row, 'Daily Cash BEP', 'daily_bep_cash'), 'Store Breakeven', rowNum, 'Daily Cash BEP').val, curr);
        const storeBep = rCurr(parseStrictNum(getB(row, 'Daily Store BEP', 'daily_bep_store'), 'Store Breakeven', rowNum, 'Daily Store BEP').val, curr);
        const compBep = rCurr(parseStrictNum(getB(row, 'Daily Company BEP', 'daily_bep_company'), 'Store Breakeven', rowNum, 'Daily Company BEP').val, curr);
        const gapCashCell = parseStrictNum(getB(row, 'Gap vs Cash BEP', 'daily_gap_vs_cash_bep'), 'Store Breakeven', rowNum, 'Gap vs Cash BEP');
        const gapCompCell = parseStrictNum(getB(row, 'Gap vs Company BEP', 'daily_gap_vs_company_bep'), 'Store Breakeven', rowNum, 'Gap vs Company BEP');
        upBep.push({
          country,
          entity_key: entityKey,
          currency: curr,
          period,
          site_id: stMatch ? stMatch.site_id : siteIdRaw,
          store_name: stMatch ? stMatch.name_en : (storeNameRaw || siteIdRaw),
          monthly_sales: monthlySales,
          store_ebitda: storeEbitda,
          store_net_profit: storeNetProfit,
          ads,
          daily_bep_cash: cashBep,
          daily_bep_store: storeBep,
          daily_bep_company: compBep,
          daily_gap_vs_cash_bep: gapCashCell.blank ? rCurr(ads - cashBep, curr) : rCurr(gapCashCell.val, curr),
          daily_gap_vs_company_bep: gapCompCell.blank ? rCurr(ads - compBep, curr) : rCurr(gapCompCell.val, curr),
          ads_usd: toUsd2(ads, curr),
          daily_bep_company_usd: toUsd2(compBep, curr),
          source_file: normText(getB(row, 'Source File', 'source_file')) || 'Uploaded Workbook',
        });
      }
      nextBep = allowAll
        ? upBep
        : nextBep.filter(r => !bepTouched.has(String(r.entity_key || '').trim())).concat(upBep);
    }

    // 7. Payroll & Manpower (optional)
    const paySheet = findSheetByName(sheets, 'Payroll & Manpower');
    let nextPayrollRosters = Array.isArray(curDoc.payrollRosters) ? curDoc.payrollRosters.slice() : [];
    if (paySheet && paySheet.rows.length) {
      const getPay = makeHeaderLookup(paySheet.headers);
      const rosterGroups = new Map();
      const payTouched = new Set();
      const baseRosterMap = new Map();
      for (const r of (Array.isArray(baseDoc.payrollRosters) ? baseDoc.payrollRosters : [])) {
        baseRosterMap.set(`${r.entity_key}|${r.period}`, r);
      }
      for (let i = 0; i < paySheet.rows.length; i += 1) {
        const row = paySheet.rows[i];
        if (row.every(c => !normText(c))) continue;
        const rowNum = i + 2;
        const country = normText(getPay(row, 'Country', 'country')).toUpperCase();
        const siteIdRaw = normText(getPay(row, 'Site ID', 'site_id'));
        const unitRaw = normText(getPay(row, 'Unit / Store', 'unit'));
        const stMatch = storeMap.get(siteIdRaw) || storeByAlias.get(unitRaw.toLowerCase()) || null;
        const entityKey = normText(getPay(row, 'Entity Key', 'Entity', 'entity_key'))
          || (stMatch ? String(stMatch.entity_key || '') : '')
          || countryToEntity.get(country)
          || '';
        enforceEntityWrite(entityKey, 'Payroll & Manpower', rowNum);
        payTouched.add(entityKey);
        const curr = normText(getPay(row, 'Currency', 'currency')).toUpperCase() || defaultCurrFor(entityKey, country);
        const period = normPeriod(getPay(row, 'Period', 'period'), 'Payroll & Manpower', rowNum);
        const hc = Math.round(parseStrictNum(getPay(row, 'Headcount', 'headcount'), 'Payroll & Manpower', rowNum, 'Headcount').val);
        const bankAmt = rCurr(parseStrictNum(getPay(row, 'Bank Due', 'bank_amount'), 'Payroll & Manpower', rowNum, 'Bank Due').val, curr);
        const cashAmt = rCurr(parseStrictNum(getPay(row, 'Cash / Cheque Due', 'cash_amount'), 'Payroll & Manpower', rowNum, 'Cash / Cheque Due').val, curr);
        const totCell = parseStrictNum(getPay(row, 'Total Net Pay', 'total_amount'), 'Payroll & Manpower', rowNum, 'Total Net Pay');
        const totAmt = totCell.blank ? rCurr(bankAmt + cashAmt, curr) : rCurr(totCell.val, curr);
        const gk = `${entityKey}|${period}`;
        if (!rosterGroups.has(gk)) {
          rosterGroups.set(gk, {
            entity_key: entityKey,
            country,
            period,
            currency: curr,
            source_file: normText(getPay(row, 'Source File', 'source_file')) || 'Uploaded Workbook',
            branches: [],
          });
        }
        rosterGroups.get(gk).branches.push({
          unit: unitRaw || (stMatch ? stMatch.name_en : siteIdRaw),
          site_id: stMatch ? stMatch.site_id : siteIdRaw,
          headcount: hc,
          bank_amount: bankAmt,
          cash_amount: cashAmt,
          total_amount: totAmt,
          total_usd: toUsd2(totAmt, curr),
        });
      }
      const upRosters = [];
      for (const [gk, grp] of rosterGroups.entries()) {
        const totalHc = grp.branches.reduce((acc, b) => acc + Number(b.headcount || 0), 0);
        const grandTot = rCurr(grp.branches.reduce((acc, b) => acc + Number(b.total_amount || 0), 0), grp.currency);
        const opsOnly = grp.branches.filter(b => storeMap.has(b.site_id));
        const opsSet = opsOnly.length ? opsOnly : grp.branches;
        const opsHc = opsSet.reduce((acc, b) => acc + Number(b.headcount || 0), 0);
        const opsBank = rCurr(opsSet.reduce((acc, b) => acc + Number(b.bank_amount || 0), 0), grp.currency);
        const opsCash = rCurr(opsSet.reduce((acc, b) => acc + Number(b.cash_amount || 0), 0), grp.currency);
        const opsTotal = rCurr(opsSet.reduce((acc, b) => acc + Number(b.total_amount || 0), 0), grp.currency);
        const baseR = baseRosterMap.get(gk);
        const baseMatch = baseR && Math.abs(Number(baseR.grand_total || 0) - grandTot) < 0.05;
        upRosters.push({
          entity_key: grp.entity_key,
          country: grp.country,
          period: grp.period,
          currency: grp.currency,
          total_headcount: baseMatch ? baseR.total_headcount : totalHc,
          operations_headcount: baseMatch ? baseR.operations_headcount : opsHc,
          operations_bank: baseMatch ? baseR.operations_bank : opsBank,
          operations_cash: baseMatch ? baseR.operations_cash : opsCash,
          operations_total: baseMatch ? baseR.operations_total : opsTotal,
          grand_total: grandTot,
          grand_total_usd: baseMatch ? baseR.grand_total_usd : toUsd2(grandTot, grp.currency),
          source_file: grp.source_file,
          branches: grp.branches,
        });
      }
      nextPayrollRosters = allowAll
        ? upRosters
        : nextPayrollRosters.filter(r => !payTouched.has(String(r.entity_key || '').trim())).concat(upRosters);
    }

    // 8. Signed Roadmap (optional, group/all-entity seats only)
    const rmSheet = findSheetByName(sheets, 'Signed Roadmap');
    let nextRoadmap = Array.isArray(curDoc.roadmapInitiatives) ? curDoc.roadmapInitiatives.slice() : [];
    if (allowAll && rmSheet && rmSheet.rows.length) {
      const getR = makeHeaderLookup(rmSheet.headers);
      const upRm = [];
      for (const row of rmSheet.rows) {
        if (row.every(c => !normText(c))) continue;
        upRm.push({
          track: normText(getR(row, 'Track', 'track')),
          item: normText(getR(row, 'Initiative', 'item')),
          owner: normText(getR(row, 'Owner', 'owner')),
          target_date: normText(getR(row, 'Target Date', 'target_date')),
          baseline: normText(getR(row, 'Baseline', 'baseline')),
          target: normText(getR(row, 'Target', 'target')),
          expected_impact: normText(getR(row, 'Expected Impact', 'expected_impact')),
        });
      }
      if (upRm.length) nextRoadmap = upRm;
    }

    // 9. Recompute hqSummaries (latest non-rollup year per entity) & diagnosticHeadline.as_of
    const baseHqByEnt = new Map();
    for (const h of (Array.isArray(baseDoc.hqSummaries) ? baseDoc.hqSummaries : [])) {
      baseHqByEnt.set(String(h.entity_key || '').trim(), h);
    }
    const nextHqSummaries = [];
    for (const ent of entities) {
      if (ent.country === 'ALL') continue;
      const ek = String(ent.key || '').trim();
      const entRows = nextEntityMonthly.filter(r => r.entity_key === ek && !r.is_ytd_rollup);
      if (!entRows.length) continue;
      const latestYr = Math.max(...entRows.map(r => Number(r.year || 0)));
      const ytdRows = entRows.filter(r => Number(r.year) === latestYr).sort((a, b) => String(a.period).localeCompare(String(b.period)));
      const lastPeriod = ytdRows[ytdRows.length - 1] ? String(ytdRows[ytdRows.length - 1].period) : `${latestYr}`;
      const curr = String(ent.defaultCurrency || ytdRows[0].currency || 'USD');
      const ytdSales = rCurr(ytdRows.reduce((acc, r) => acc + Number(r.sales || 0), 0), curr);
      const ytdStoreContrib = rCurr(ytdRows.reduce((acc, r) => acc + Number(r.store_net_contrib || 0), 0), curr);
      const ytdHqStaff = rCurr(ytdRows.reduce((acc, r) => acc + Number(r.hq_staff_cost || 0), 0), curr);
      const ytdHqOther = rCurr(ytdRows.reduce((acc, r) => acc + Number(r.hq_other_cost || 0), 0), curr);
      const ytdHqTotal = rCurr(ytdRows.reduce((acc, r) => acc + Number(r.hq_total_burn || 0), 0), curr);
      const ytdNet = rCurr(ytdRows.reduce((acc, r) => acc + Number(r.company_net_profit || 0), 0), curr);
      const deptBreak = {};
      for (const ab of nextAbove) {
        if (ab.entity_key === ek && !ab.is_ytd_rollup && String(ab.period || '').startsWith(`${latestYr}-`)) {
          const dName = ab.department || 'HQ';
          deptBreak[dName] = rCurr((deptBreak[dName] || 0) + Number(ab.total_dept_cost || 0), curr);
        }
      }
      const baseHq = baseHqByEnt.get(ek);
      const sameSales = baseHq && Math.abs(Number(baseHq.ytd_sales || 0) - ytdSales) < 0.05 && String(baseHq.period || '').startsWith(lastPeriod);
      nextHqSummaries.push({
        entity_key: ek,
        country: String(ent.country || ''),
        currency: curr,
        period: `${lastPeriod} YTD`,
        ytd_sales: ytdSales,
        ytd_store_contribution: ytdStoreContrib,
        ytd_hq_staff_cost: ytdHqStaff,
        ytd_hq_other_expense: ytdHqOther,
        ytd_hq_total_dept_cost: ytdHqTotal,
        ytd_company_net_before_adj: sameSales ? baseHq.ytd_company_net_before_adj : ytdNet,
        adjustments: sameSales && Array.isArray(baseHq.adjustments) ? baseHq.adjustments : [],
        ytd_company_net_after_adj: ytdNet,
        partner_shares: sameSales && Array.isArray(baseHq.partner_shares) ? baseHq.partner_shares : [],
        dept_breakdown: Object.keys(deptBreak).length ? deptBreak : (baseHq && baseHq.dept_breakdown ? baseHq.dept_breakdown : {}),
      });
    }

    const monthlyPeriods = nextEntityMonthly
      .filter(r => !r.is_ytd_rollup && /^\d{4}-\d{2}$/.test(String(r.period || '')))
      .map(r => String(r.period))
      .sort();
    const maxPeriod = monthlyPeriods.length ? monthlyPeriods[monthlyPeriods.length - 1] : '';
    const computedAsOf = lastDayOfMonth(maxPeriod) || ((baseDoc.diagnosticHeadline && baseDoc.diagnosticHeadline.as_of) || '');

    const nextDoc = {
      ...curDoc,
      schemaVersion: Number(baseDoc.schemaVersion || 1),
      accountType: 'client',
      tenantSlug: String(baseDoc.tenantSlug || '').toLowerCase(),
      routePrefix: String(baseDoc.routePrefix || '/app/client/'),
      isolatedFromOwnerApp: true,
      clientName: baseDoc.clientName,
      vertical: baseDoc.vertical,
      parentVertical: baseDoc.parentVertical,
      fxRates: baseDoc.fxRates,
      currencyMeta: baseDoc.currencyMeta,
      entities: baseDoc.entities,
      stores: mergedStores,
      monthlyStorePnl: nextStorePnl,
      entityMonthlySummary: nextEntityMonthly,
      [consKey]: nextConsPnl,
      aboveStoreMonthly: nextAbove,
      hqSummaries: nextHqSummaries,
      channelMixMonthly: nextChMix,
      channelPnlSummaries: nextChPnl,
      aggregatorContracts: Array.isArray(curDoc.aggregatorContracts) && curDoc.aggregatorContracts.length
        ? curDoc.aggregatorContracts
        : (Array.isArray(baseDoc.aggregatorContracts) ? baseDoc.aggregatorContracts : []),
      storeBreakeven: nextBep,
      payrollRosters: nextPayrollRosters,
      statutoryAudits: Array.isArray(curDoc.statutoryAudits) ? curDoc.statutoryAudits : (Array.isArray(baseDoc.statutoryAudits) ? baseDoc.statutoryAudits : []),
      roadmapInitiatives: nextRoadmap,
      diagnosticHeadline: {
        ...(curDoc.diagnosticHeadline || baseDoc.diagnosticHeadline || {}),
        as_of: computedAsOf,
      },
    };

    const rowCounts = {
      stores: nextDoc.stores.length,
      monthlyStorePnl: nextDoc.monthlyStorePnl.length,
      entityMonthlySummary: nextDoc.entityMonthlySummary.length,
      aboveStoreMonthly: nextDoc.aboveStoreMonthly.length,
      channelMixMonthly: nextDoc.channelMixMonthly.length,
      channelPnlSummaries: nextDoc.channelPnlSummaries.length,
      storeBreakeven: nextDoc.storeBreakeven.length,
      payrollRosters: nextDoc.payrollRosters.length,
    };

    return {
      ok: true,
      doc: nextDoc,
      summary: {
        asOf: computedAsOf,
        maxPeriod,
        periodsCount: new Set(monthlyPeriods).size,
        touchedEntities: Array.from(touchedEntities),
        rowCounts,
      },
    };
  } catch (err) {
    if (err && err.ok === false && err.status) return err;
    return makeWorkbookError(422, 'workbook_parse_error', (err && err.message) || 'Unable to parse workbook contents.');
  }
}
