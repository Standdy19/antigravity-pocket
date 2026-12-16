import fs from 'node:fs';
import zlib from 'node:zlib';

const MAX_ZIP_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_XLSX_ROWS = 300;
const MAX_XLSX_COLS = 40;
const MAX_PPTX_SLIDES = 80;
const MAX_DOCX_BLOCKS = 600;

export const OFFICE_EXTS = new Set(['.docx', '.xlsx', '.pptx', '.doc', '.xls', '.ppt']);
export const PREVIEWABLE_BINARY_EXTS = new Set(['.docx', '.xlsx', '.pptx', '.doc', '.xls', '.ppt', '.pdf']);

export const BINARY_MIME_BY_EXT = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
};

function decodeXmlEntities(str) {
  if (!str || !str.includes('&')) return str || '';
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, ent) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const code = parseInt(ent.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    if (ent.startsWith('#')) {
      const code = parseInt(ent.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return m;
  });
}

function getAttr(attrStr, name) {
  if (!attrStr) return '';
  const re = new RegExp(`(?:^|\\s)(?:[a-zA-Z0-9_-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(attrStr);
  return decodeXmlEntities(m ? m[1] ?? m[2] ?? '' : '');
}

export function isZipBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 22 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05);
}

function parseCentralDirectory(cdBuf, entryCount) {
  const entries = new Map();
  const entriesLower = new Map();
  let off = 0;
  for (let i = 0; i < entryCount && off + 46 <= cdBuf.length; i++) {
    if (cdBuf.readUInt32LE(off) !== 0x02014b50) break;
    const method = cdBuf.readUInt16LE(off + 10);
    const compSize = cdBuf.readUInt32LE(off + 20);
    const uncompSize = cdBuf.readUInt32LE(off + 24);
    const nameLen = cdBuf.readUInt16LE(off + 28);
    const extraLen = cdBuf.readUInt16LE(off + 30);
    const commentLen = cdBuf.readUInt16LE(off + 32);
    const localHeaderOff = cdBuf.readUInt32LE(off + 42);
    const name = cdBuf.subarray(off + 46, off + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    off += 46 + nameLen + extraLen + commentLen;
    const rec = { name, method, compSize, uncompSize, localHeaderOff };
    entries.set(name, rec);
    entriesLower.set(name.toLowerCase(), rec);
  }
  return {
    entries,
    lookup: (name) => entries.get(name) || entriesLower.get(String(name || '').toLowerCase()),
  };
}

function findEocdOffset(tailBuf) {
  for (let i = tailBuf.length - 22; i >= 0; i--) {
    if (tailBuf[i] === 0x50 && tailBuf[i + 1] === 0x4b && tailBuf[i + 2] === 0x05 && tailBuf[i + 3] === 0x06) {
      return i;
    }
  }
  return -1;
}

/**
 * Minimal, zero-dependency PKZIP Central Directory reader (supports Store=0 & Deflate=8).
 */
export function readZipMap(buf) {
  if (!isZipBuffer(buf)) throw new Error('Not a valid ZIP archive');

  const tailStart = Math.max(0, buf.length - 65557);
  const tail = buf.subarray(tailStart);
  const relEocd = findEocdOffset(tail);
  if (relEocd < 0) throw new Error('ZIP central directory not found');
  const eocdPos = tailStart + relEocd;

  const entryCount = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  const { entries, lookup } = parseCentralDirectory(buf.subarray(cdOffset, cdOffset + cdSize), entryCount);

  return {
    names: () => [...entries.keys()],
    has: (name) => Boolean(lookup(name)),
    readText: (name) => {
      const e = lookup(name);
      if (!e) return '';
      if (e.uncompSize > MAX_ZIP_ENTRY_BYTES) {
        throw new Error(`Archive entry too large: ${name}`);
      }
      const lh = e.localHeaderOff;
      if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) return '';
      const lNameLen = buf.readUInt16LE(lh + 26);
      const lExtraLen = buf.readUInt16LE(lh + 28);
      const dataStart = lh + 30 + lNameLen + lExtraLen;
      const slice = buf.subarray(dataStart, dataStart + e.compSize);
      if (e.method === 0) return slice.toString('utf8');
      if (e.method === 8) return zlib.inflateRawSync(slice, { maxOutputLength: MAX_ZIP_ENTRY_BYTES }).toString('utf8');
      return '';
    },
  };
}

/**
 * Random-access PKZIP file reader: reads ONLY EOCD + Central Directory + requested XML entries
 * without loading embedded media (handles 200MB+ photo-heavy .xlsx/.pptx/.docx in < 1MB RAM).
 */
export function openZipFileMap(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const fileSize = fs.fstatSync(fd).size;
    if (fileSize < 22) throw new Error('Not a valid ZIP archive');
    const magic = Buffer.allocUnsafe(4);
    fs.readSync(fd, magic, 0, 4, 0);
    if (magic[0] !== 0x50 || magic[1] !== 0x4b || (magic[2] !== 0x03 && magic[2] !== 0x05)) {
      throw new Error('Not a valid ZIP archive');
    }

    const tailLen = Math.min(fileSize, 65557);
    const tail = Buffer.allocUnsafe(tailLen);
    fs.readSync(fd, tail, 0, tailLen, fileSize - tailLen);
    const relEocd = findEocdOffset(tail);
    if (relEocd < 0) throw new Error('ZIP central directory not found');

    const entryCount = tail.readUInt16LE(relEocd + 10);
    const cdSize = tail.readUInt32LE(relEocd + 12);
    const cdOffset = tail.readUInt32LE(relEocd + 16);
    if (cdSize > 32 * 1024 * 1024 || cdOffset + cdSize > fileSize) {
      throw new Error('ZIP central directory invalid');
    }
    const cdBuf = Buffer.allocUnsafe(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);
    const { entries, lookup } = parseCentralDirectory(cdBuf, entryCount);

    return {
      names: () => [...entries.keys()],
      has: (name) => Boolean(lookup(name)),
      readText: (name) => {
        const e = lookup(name);
        if (!e) return '';
        if (e.uncompSize > MAX_ZIP_ENTRY_BYTES || e.compSize > MAX_ZIP_ENTRY_BYTES) {
          throw new Error(`Archive entry too large: ${name}`);
        }
        const lh = Buffer.allocUnsafe(30);
        if (e.localHeaderOff + 30 > fileSize) return '';
        fs.readSync(fd, lh, 0, 30, e.localHeaderOff);
        if (lh.readUInt32LE(0) !== 0x04034b50) return '';
        const lNameLen = lh.readUInt16LE(26);
        const lExtraLen = lh.readUInt16LE(28);
        const dataStart = e.localHeaderOff + 30 + lNameLen + lExtraLen;
        if (dataStart + e.compSize > fileSize) return '';
        const slice = Buffer.allocUnsafe(e.compSize);
        fs.readSync(fd, slice, 0, e.compSize, dataStart);
        if (e.method === 0) return slice.toString('utf8');
        if (e.method === 8) return zlib.inflateRawSync(slice, { maxOutputLength: MAX_ZIP_ENTRY_BYTES }).toString('utf8');
        return '';
      },
      close: () => {
        try {
          fs.closeSync(fd);
        } catch {}
      },
    };
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {}
    throw err;
  }
}

// ===== 1. Word (.docx) Parser =====
function extractWordParagraphText(pXml) {
  let out = '';
  const tokenRe = /<w:(t|tab|br|cr)\b[^>]*>(?:([\s\S]*?)<\/w:\1>)?/g;
  let m;
  while ((m = tokenRe.exec(pXml)) !== null) {
    const tag = m[1];
    if (tag === 't') out += decodeXmlEntities(m[2] || '');
    else if (tag === 'tab') out += '  ';
    else if (tag === 'br' || tag === 'cr') out += '\n';
  }
  return out.replace(/\r/g, '').trim();
}

function detectWordHeadingLevel(pXml) {
  const pStyle = pXml.match(/<w:pStyle\b([^>]*)\/?>/);
  if (!pStyle) return 0;
  const val = getAttr(pStyle[1], 'val');
  if (!val) return 0;
  if (/^title$/i.test(val)) return 1;
  if (/^subtitle$/i.test(val)) return 2;
  const hm = val.match(/^(?:heading|标题|toc)\s*([1-6])$/i) || val.match(/^([1-6])$/);
  if (hm) return Number(hm[1]);
  return 0;
}

function parseWordTable(tblXml) {
  const rows = [];
  const trRe = /<w:tr\b[\s\S]*?<\/w:tr>/g;
  let trM;
  while ((trM = trRe.exec(tblXml)) !== null && rows.length < 150) {
    const cells = [];
    const tcRe = /<w:tc\b[\s\S]*?<\/w:tc>/g;
    let tcM;
    while ((tcM = tcRe.exec(trM[0])) !== null && cells.length < 30) {
      const cellXml = tcM[0];
      const paras = [];
      const pRe = /<w:p\b[\s\S]*?<\/w:p>/g;
      let pM;
      while ((pM = pRe.exec(cellXml)) !== null) {
        const txt = extractWordParagraphText(pM[0]);
        if (txt) paras.push(txt);
      }
      const spanM = cellXml.match(/<w:gridSpan\b([^>]*)\/?>/);
      const colspan = spanM ? Math.max(1, parseInt(getAttr(spanM[1], 'val') || '1', 10) || 1) : 1;
      cells.push({ text: paras.join('\n'), colspan });
    }
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

function parseDocxZip(zip) {
  const docXml = zip.readText('word/document.xml');
  if (!docXml) throw new Error('无效的 Word (.docx) 文件：缺少 word/document.xml');

  const bodyM = docXml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/);
  const body = bodyM ? bodyM[1] : docXml;

  // Walk top-level <w:p> and <w:tbl> elements cleanly by scanning tags
  const blocks = [];
  const plainLines = [];
  const tagRe = /<(w:p|w:tbl)\b(?:\s[^>]*)?>|<\/(w:p|w:tbl)>/g;
  let depthTbl = 0;
  let blockStart = -1;
  let blockTag = '';
  let m;

  while ((m = tagRe.exec(body)) !== null && blocks.length < MAX_DOCX_BLOCKS) {
    const openTag = m[1];
    const closeTag = m[2];
    if (openTag) {
      if (openTag === 'w:tbl') {
        if (depthTbl === 0 && !blockTag) {
          blockTag = 'w:tbl';
          blockStart = m.index;
        }
        depthTbl++;
      } else if (openTag === 'w:p' && depthTbl === 0 && !blockTag) {
        blockTag = 'w:p';
        blockStart = m.index;
      }
    } else if (closeTag) {
      if (closeTag === 'w:tbl') {
        depthTbl = Math.max(0, depthTbl - 1);
        if (depthTbl === 0 && blockTag === 'w:tbl') {
          const tblXml = body.slice(blockStart, tagRe.lastIndex);
          const rows = parseWordTable(tblXml);
          if (rows.length > 0) {
            blocks.push({ type: 'table', rows });
            for (const r of rows) plainLines.push(r.map((c) => c.text.replace(/\n/g, ' ')).join('\t'));
          }
          blockTag = '';
          blockStart = -1;
        }
      } else if (closeTag === 'w:p' && depthTbl === 0 && blockTag === 'w:p') {
        const pXml = body.slice(blockStart, tagRe.lastIndex);
        const text = extractWordParagraphText(pXml);
        if (text) {
          const level = detectWordHeadingLevel(pXml);
          const isList = /<w:numPr\b/.test(pXml);
          if (level > 0) {
            blocks.push({ type: 'heading', level, text });
            plainLines.push(`${'#'.repeat(level)} ${text}`);
          } else if (isList) {
            blocks.push({ type: 'list', text });
            plainLines.push(`• ${text}`);
          } else {
            const isBoldOnly = /<w:b(?:\s|\/|>)/.test(pXml) && !/<w:b\b[^>]*val="(?:0|false)"/.test(pXml) && text.length <= 60;
            blocks.push({ type: 'paragraph', text, bold: isBoldOnly });
            plainLines.push(text);
          }
        }
        blockTag = '';
        blockStart = -1;
      }
    }
  }

  return {
    kind: 'docx',
    blocks,
    truncated: blocks.length >= MAX_DOCX_BLOCKS,
    plainText: plainLines.join('\n\n'),
  };
}

export function parseDocxBuffer(buf) {
  return parseDocxZip(readZipMap(buf));
}

// ===== 2. Excel (.xlsx) Parser =====
function colLettersToIndex(letters) {
  let idx = 0;
  const up = String(letters || '').toUpperCase();
  for (let i = 0; i < up.length; i++) {
    idx = idx * 26 + (up.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function parseSharedStrings(xml) {
  const out = [];
  if (!xml) return out;
  const siRe = /<(?:[a-zA-Z0-9_-]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?si>/g;
  let m;
  while ((m = siRe.exec(xml)) !== null) {
    let text = '';
    const tRe = /<(?:[a-zA-Z0-9_-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?t>/g;
    let tm;
    while ((tm = tRe.exec(m[1])) !== null) {
      text += decodeXmlEntities(tm[1]);
    }
    out.push(text);
  }
  return out;
}

function parseXlsxSheetXml(xml, sharedStrings) {
  const rows = [];
  let maxCols = 0;
  let totalRows = 0;
  const rowRe = /<(?:[a-zA-Z0-9_-]+:)?row\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?row>/g;
  let rm;
  while ((rm = rowRe.exec(xml)) !== null) {
    totalRows++;
    if (rows.length >= MAX_XLSX_ROWS) continue;
    const rowArr = [];
    const cellRe = /<(?:[a-zA-Z0-9_-]+:)?c\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?c>)/g;
    let cm;
    let fallbackCol = 0;
    while ((cm = cellRe.exec(rm[1])) !== null) {
      const attrs = cm[1] || '';
      const inner = cm[2] || '';
      const ref = getAttr(attrs, 'r');
      const colMatch = ref.match(/^([A-Za-z]+)/);
      const colIdx = colMatch ? colLettersToIndex(colMatch[1]) : fallbackCol;
      fallbackCol = colIdx + 1;
      if (colIdx >= MAX_XLSX_COLS) continue;

      const t = getAttr(attrs, 't');
      let val = '';
      if (t === 's') {
        const vm = inner.match(/<(?:[a-zA-Z0-9_-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?v>/);
        const sIdx = vm ? parseInt(vm[1].trim(), 10) : -1;
        val = sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : '';
      } else if (t === 'inlineStr') {
        const tRe = /<(?:[a-zA-Z0-9_-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?t>/g;
        let tm;
        while ((tm = tRe.exec(inner)) !== null) val += decodeXmlEntities(tm[1]);
      } else if (t === 'b') {
        const vm = inner.match(/<(?:[a-zA-Z0-9_-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?v>/);
        val = vm && vm[1].trim() === '1' ? 'TRUE' : 'FALSE';
      } else {
        const vm = inner.match(/<(?:[a-zA-Z0-9_-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?v>/);
        val = vm ? decodeXmlEntities(vm[1].trim()) : '';
      }
      rowArr[colIdx] = val;
      if (colIdx + 1 > maxCols) maxCols = colIdx + 1;
    }
    const hasAny = rowArr.some((v) => v !== undefined && String(v).trim() !== '');
    if (hasAny) {
      rows.push(rowArr);
    }
  }
  const normalizedRows = rows.map((r) => {
    const out = new Array(maxCols);
    for (let i = 0; i < maxCols; i++) out[i] = r[i] ?? '';
    return out;
  });
  return { rows: normalizedRows, totalRows, truncated: totalRows > MAX_XLSX_ROWS };
}

function parseXlsxZip(zip) {
  const sharedStrings = parseSharedStrings(zip.readText('xl/sharedStrings.xml'));

  // Resolve sheet names & targets via workbook.xml + rels
  const wbXml = zip.readText('xl/workbook.xml');
  const relsXml = zip.readText('xl/_rels/workbook.xml.rels');
  const relMap = new Map();
  if (relsXml) {
    const relRe = /<(?:[a-zA-Z0-9_-]+:)?Relationship\b([^>]*)\/?>/g;
    let m;
    while ((m = relRe.exec(relsXml)) !== null) {
      const id = getAttr(m[1], 'Id');
      const target = getAttr(m[1], 'Target');
      if (id && target) relMap.set(id, target);
    }
  }

  const sheetSpecs = [];
  if (wbXml) {
    const shRe = /<(?:[a-zA-Z0-9_-]+:)?sheet\b([^>]*)\/?>/g;
    let m;
    while ((m = shRe.exec(wbXml)) !== null) {
      const name = getAttr(m[1], 'name') || `Sheet${sheetSpecs.length + 1}`;
      const rId = getAttr(m[1], 'id');
      let target = relMap.get(rId) || `worksheets/sheet${sheetSpecs.length + 1}.xml`;
      target = target.replace(/\\/g, '/').replace(/^(?:\.\.\/)+/, '').replace(/^\/+/, '');
      if (!target.toLowerCase().startsWith('xl/')) target = `xl/${target}`;
      sheetSpecs.push({ name, target });
    }
  }
  if (sheetSpecs.length === 0) {
    const fallbackNames = zip
      .names()
      .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))
      .sort((a, b) => {
        const na = parseInt(a.match(/(\d+)\.xml$/)?.[1] || '0', 10);
        const nb = parseInt(b.match(/(\d+)\.xml$/)?.[1] || '0', 10);
        return na - nb;
      });
    fallbackNames.forEach((t, i) => sheetSpecs.push({ name: `Sheet${i + 1}`, target: t }));
  }

  const sheets = [];
  const plainParts = [];
  for (const spec of sheetSpecs.slice(0, 20)) {
    const xml = zip.readText(spec.target);
    if (!xml) continue;
    const parsed = parseXlsxSheetXml(xml, sharedStrings);
    sheets.push({ name: spec.name, ...parsed });
    const textLines = parsed.rows.map((r) => r.join('\t')).join('\n');
    plainParts.push(`=== ${spec.name} ===\n${textLines}`);
  }
  if (sheets.length === 0) throw new Error('无效的 Excel (.xlsx) 文件：未找到工作表');

  return {
    kind: 'xlsx',
    sheets,
    plainText: plainParts.join('\n\n'),
  };
}

export function parseXlsxBuffer(buf) {
  return parseXlsxZip(readZipMap(buf));
}

// ===== 3. PowerPoint (.pptx) Parser =====
function extractDrawingTextRuns(xml) {
  const paras = [];
  const pRe = /<a:p\b[\s\S]*?<\/a:p>/g;
  let pm;
  while ((pm = pRe.exec(xml)) !== null) {
    let line = '';
    const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
    let tm;
    while ((tm = tRe.exec(pm[0])) !== null) {
      line += decodeXmlEntities(tm[1]);
    }
    const clean = line.trim();
    if (clean) paras.push(clean);
  }
  return paras;
}

function parsePptxTable(tblXml) {
  const rows = [];
  const trRe = /<a:tr\b[\s\S]*?<\/a:tr>/g;
  let trM;
  while ((trM = trRe.exec(tblXml)) !== null && rows.length < 80) {
    const cells = [];
    const tcRe = /<a:tc\b[\s\S]*?<\/a:tc>/g;
    let tcM;
    while ((tcM = tcRe.exec(trM[0])) !== null && cells.length < 24) {
      cells.push(extractDrawingTextRuns(tcM[0]).join('\n'));
    }
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

function parsePptxZip(zip) {
  const slidePaths = zip
    .names()
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
    .sort((a, b) => {
      const na = parseInt(a.match(/(\d+)\.xml$/)?.[1] || '0', 10);
      const nb = parseInt(b.match(/(\d+)\.xml$/)?.[1] || '0', 10);
      return na - nb;
    });
  if (slidePaths.length === 0) throw new Error('无效的 PowerPoint (.pptx) 文件：未找到幻灯片');

  const slides = [];
  const plainParts = [];
  for (let i = 0; i < Math.min(slidePaths.length, MAX_PPTX_SLIDES); i++) {
    const slideXml = zip.readText(slidePaths[i]);
    const slideNum = parseInt(slidePaths[i].match(/(\d+)\.xml$/)?.[1] || String(i + 1), 10);
    let title = '';
    const paragraphs = [];
    const tables = [];

    // Extract tables first
    const tblRe = /<a:tbl\b[\s\S]*?<\/a:tbl>/g;
    let tm;
    while ((tm = tblRe.exec(slideXml)) !== null) {
      const rows = parsePptxTable(tm[0]);
      if (rows.length > 0) tables.push(rows);
    }

    // Extract shape text excluding table XML
    const withoutTbl = slideXml.replace(/<a:tbl\b[\s\S]*?<\/a:tbl>/g, '');
    const spRe = /<p:sp\b[\s\S]*?<\/p:sp>/g;
    let sm;
    while ((sm = spRe.exec(withoutTbl)) !== null) {
      const spXml = sm[0];
      const isTitle = /<p:ph\b[^>]*type="(?:title|ctrTitle)"/.test(spXml);
      const lines = extractDrawingTextRuns(spXml);
      if (lines.length === 0) continue;
      if (isTitle && !title) {
        title = lines.join(' ');
      } else {
        paragraphs.push(...lines);
      }
    }

    const notesXml = zip.readText(`ppt/notesSlides/notesSlide${slideNum}.xml`);
    const notes = notesXml ? extractDrawingTextRuns(notesXml).filter((l) => !/^\d+$/.test(l)).join('\n') : '';

    slides.push({ index: i + 1, title, paragraphs, tables, notes });
    plainParts.push(
      `[第 ${i + 1} 页] ${title || ''}\n${paragraphs.join('\n')}${notes ? `\n备注：${notes}` : ''}`.trim(),
    );
  }

  return {
    kind: 'pptx',
    slides,
    totalSlides: slidePaths.length,
    truncated: slidePaths.length > MAX_PPTX_SLIDES,
    plainText: plainParts.join('\n\n'),
  };
}

export function parsePptxBuffer(buf) {
  return parsePptxZip(readZipMap(buf));
}

function dispatchOfficeZip(zip, lower) {
  if (zip.has('word/document.xml') || lower === '.docx') return parseDocxZip(zip);
  if (zip.has('xl/workbook.xml') || lower === '.xlsx') return parseXlsxZip(zip);
  if (zip.names().some((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n)) || lower === '.pptx') {
    return parsePptxZip(zip);
  }
  return { kind: 'legacy-office', ext: lower, plainText: '' };
}

/**
 * Unified dispatcher for in-memory Office & PDF buffers.
 */
export function parseOfficePreview(buf, ext) {
  const lower = String(ext || '').toLowerCase();
  if (lower === '.pdf') {
    return { kind: 'pdf', plainText: '' };
  }
  if (isZipBuffer(buf)) {
    return dispatchOfficeZip(readZipMap(buf), lower);
  }
  return {
    kind: 'legacy-office',
    ext: lower,
    plainText: '',
  };
}

/**
 * Unified random-access file dispatcher for large Office & PDF files (zero full-file RAM buffering).
 */
export function parseOfficeFilePreview(filePath, ext) {
  const lower = String(ext || '').toLowerCase();
  if (lower === '.pdf') {
    return { kind: 'pdf', plainText: '' };
  }
  let zip = null;
  try {
    zip = openZipFileMap(filePath);
  } catch {
    return { kind: 'legacy-office', ext: lower, plainText: '' };
  }
  try {
    return dispatchOfficeZip(zip, lower);
  } finally {
    zip.close();
  }
}
