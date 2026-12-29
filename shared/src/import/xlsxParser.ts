import { childNodes, findAll, parseXml } from './xmlParser';
import { mapTableRowsToBundle } from './csvParser';
import type { FormatParser, ImportEntityType, ParsedImportBundle } from './types';

/**
 * Pure TypeScript, zero-dependency `.xlsx` reader.
 * Reads ZIP local entries (stored=0 or deflated=8) using the platform
 * `DecompressionStream('deflate-raw')` (supported in modern browsers, Tauri
 * WebView, and Node 18+), avoiding vulnerable SheetJS npm dependencies.
 */

interface ZipEntry {
  name: string;
  method: number;
  compressed: Uint8Array;
}

function readU16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function decodeUtf8(bytes: Uint8Array): string {
  const TD = (globalThis as unknown as { TextDecoder?: new (enc: string) => { decode(input: Uint8Array): string } }).TextDecoder;
  if (TD) return new TD('utf-8').decode(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function readZipEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = new Map<string, ZipEntry>();

  // Locate End of Central Directory (EOCD: 0x06054b50)
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (readU32(view, i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid XLSX archive (missing ZIP central directory).');
  }

  const cdCount = readU16(view, eocdOffset + 10);
  let cdOffset = readU32(view, eocdOffset + 16);

  for (let i = 0; i < cdCount; i++) {
    if (readU32(view, cdOffset) !== 0x02014b50) break;
    const method = readU16(view, cdOffset + 10);
    const compSize = readU32(view, cdOffset + 20);
    const nameLen = readU16(view, cdOffset + 28);
    const extraLen = readU16(view, cdOffset + 30);
    const commentLen = readU16(view, cdOffset + 32);
    const localHeaderOffset = readU32(view, cdOffset + 42);
    const name = decodeUtf8(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));

    const localNameLen = readU16(view, localHeaderOffset + 26);
    const localExtraLen = readU16(view, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    entries.set(name, {
      name,
      method,
      compressed: bytes.subarray(dataStart, dataStart + compSize),
    });

    cdOffset += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const DS = (globalThis as unknown as { DecompressionStream?: new (fmt: string) => unknown }).DecompressionStream;
  if (DS) {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const blob = new Blob([copy.buffer as unknown as string]) as unknown as {
      stream(): { pipeThrough(t: unknown): unknown };
    };
    const stream = blob.stream().pipeThrough(new DS('deflate-raw'));
    const ab = await new Response(stream as unknown as string).arrayBuffer();
    return new Uint8Array(ab);
  }
  throw new Error('DecompressionStream is unavailable in this runtime for compressed XLSX files.');
}

async function readEntryText(entries: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const entry = entries.get(name);
  if (!entry) return null;
  let raw: Uint8Array;
  if (entry.method === 0) {
    raw = entry.compressed;
  } else if (entry.method === 8) {
    raw = await inflateRaw(entry.compressed);
  } else {
    throw new Error(`Unsupported XLSX compression method: ${entry.method}`);
  }
  return decodeUtf8(raw);
}

function colRefToIndex(ref: string): number {
  const letters = /^([A-Z]+)/i.exec(ref)?.[1]?.toUpperCase() || 'A';
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

export async function extractXlsxRows(bytes: Uint8Array): Promise<string[][]> {
  const entries = readZipEntries(bytes);
  const sharedStringsXml = await readEntryText(entries, 'xl/sharedStrings.xml');
  const sharedStrings: string[] = [];
  if (sharedStringsXml) {
    const ssRoot = parseXml(sharedStringsXml);
    for (const si of findAll(ssRoot, 'SI')) {
      const texts = findAll(si, 'T').map((t) => t.text);
      sharedStrings.push(texts.join(''));
    }
  }

  // Prefer sheet1.xml; fall back to first xl/worksheets/sheet*.xml
  let sheetXml = await readEntryText(entries, 'xl/worksheets/sheet1.xml');
  if (!sheetXml) {
    const firstSheet = Array.from(entries.keys())
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort()[0];
    if (firstSheet) {
      sheetXml = await readEntryText(entries, firstSheet);
    }
  }
  if (!sheetXml) {
    throw new Error('No worksheet found inside XLSX file.');
  }

  const sheetRoot = parseXml(sheetXml);
  const rows: string[][] = [];
  for (const rowNode of findAll(sheetRoot, 'ROW')) {
    const rowCells: string[] = [];
    for (const cell of childNodes(rowNode, 'C')) {
      const ref = cell.attrs.R || '';
      const colIdx = ref ? colRefToIndex(ref) : rowCells.length;
      const cellType = cell.attrs.T || '';
      let value = '';
      if (cellType === 'inlineStr') {
        value = findAll(cell, 'T').map((t) => t.text).join('');
      } else {
        const vNode = childNodes(cell, 'V')[0];
        const rawVal = vNode?.text ?? '';
        if (cellType === 's') {
          value = sharedStrings[Number(rawVal)] ?? '';
        } else {
          value = rawVal;
        }
      }
      while (rowCells.length <= colIdx) rowCells.push('');
      rowCells[colIdx] = value.trim();
    }
    if (rowCells.some((c) => c.length > 0)) {
      rows.push(rowCells);
    }
  }

  return rows;
}

export const xlsxParser: FormatParser = {
  format: 'xlsx',
  canParse(fileName: string): boolean {
    return /\.xlsx$/i.test(fileName);
  },
  async parse(fileName: string, content: string | Uint8Array, defaultEntity?: ImportEntityType): Promise<ParsedImportBundle> {
    if (typeof content === 'string') {
      throw new Error('XLSX parser requires binary Uint8Array content.');
    }
    const rows = await extractXlsxRows(content);
    return mapTableRowsToBundle(fileName, 'xlsx', rows, defaultEntity);
  },
};
