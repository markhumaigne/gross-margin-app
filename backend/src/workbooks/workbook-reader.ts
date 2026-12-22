import { Inflate, zipSync } from 'fflate';
import { MEMORY_COST, WorkbookLimits, WorkbookTooLargeError } from './workbook-limits';

/** One file inside a workbook. */
export interface WorkbookPart {
  name: string;
  /** Its expanded contents, a chunk at a time. Stopping early releases what reading it held. */
  read(): Iterable<Uint8Array>;
}

/**
 * Reads the parts of a workbook, counting what they really expand to as each chunk arrives, and
 * stops at the first chunk over the limits, before anything is parsed.
 */
export function readParts(
  parts: Iterable<WorkbookPart>,
  limits: Pick<WorkbookLimits, 'expandedBytes' | 'memory'>,
): Record<string, Uint8Array> {
  const contents: Record<string, Uint8Array> = Object.create(null);
  let expanded = 0;
  let elements = 0;
  for (const part of parts) {
    const chunks: Uint8Array[] = [];
    for (const chunk of part.read()) {
      expanded += chunk.length;
      elements += countElements(chunk);
      if (
        expanded > limits.expandedBytes ||
        expanded + elements * MEMORY_COST.xmlElement > limits.memory
      )
        throw new WorkbookTooLargeError();
      chunks.push(chunk);
    }
    contents[part.name] = Buffer.concat(chunks);
  }
  return contents;
}

/**
 * The .xlsx `file` with its XML parts expanded within the limits: an uncompressed copy, so that
 * SheetJS reads exactly what was counted and never expands anything itself.
 */
export function readXlsx(
  file: Buffer,
  limits: Pick<WorkbookLimits, 'expandedBytes' | 'memory' | 'zipEntries'>,
): Buffer {
  try {
    const copy = zipSync(readParts(xlsxParts(file, limits.zipEntries), limits), { level: 0 });
    return Buffer.from(copy.buffer, copy.byteOffset, copy.byteLength);
  } catch (error) {
    if (error instanceof WorkbookTooLargeError) throw error;
    throw new Error(
      'the file is damaged. Open it in Excel, save it again and upload the new copy.',
    );
  }
}

/** Opening tags, counted by their "<": closing tags add nothing once a sheet is read. */
function countElements(chunk: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < chunk.length; i++) if (chunk[i] === 0x3c && chunk[i + 1] !== 0x2f) count++;
  return count;
}

/**
 * What SheetJS needs from an .xlsx. Images, macros and printer settings are never expanded, and
 * without its own parts another format renamed to .xlsx (.xlsb, .ods, .numbers) is not read.
 */
const XML_PART = /^(?!META-INF[\\/]|objectdata\.xml$).*\.(xml|rels|vml)$/i;

const END_OF_DIRECTORY = Buffer.from('PK\x05\x06', 'latin1');
const DIRECTORY_ENTRY = 0x02014b50;
const STORED = 0;
const DEFLATED = 8;

/** The XML parts of an .xlsx, from the ZIP's central directory. Throws when it is malformed. */
function* xlsxParts(file: Buffer, maxEntries: number): Generator<WorkbookPart> {
  const end = file.lastIndexOf(END_OF_DIRECTORY);
  if (end < 0) throw new Error('no central directory');
  const entries = file.readUInt16LE(end + 10);
  if (entries > maxEntries) throw new WorkbookTooLargeError();
  let at = file.readUInt32LE(end + 16);
  for (let i = 0; i < entries; i++) {
    if (file.readUInt32LE(at) !== DIRECTORY_ENTRY) throw new Error('not a directory entry');
    const method = file.readUInt16LE(at + 10);
    const nameEnd = at + 46 + file.readUInt16LE(at + 28);
    const extraEnd = nameEnd + file.readUInt16LE(at + 30);
    const name = file.toString('utf8', at + 46, nameEnd);
    if (XML_PART.test(name)) {
      const size = compressedSize(file, at, nameEnd, extraEnd);
      const header = file.readUInt32LE(at + 42);
      const start = header + 30 + file.readUInt16LE(header + 26) + file.readUInt16LE(header + 28);
      if (start + size > file.length) throw new Error('data past the end');
      const data = file.subarray(start, start + size);
      if (method === DEFLATED) yield { name, read: () => inflate(data) };
      else if (method === STORED) yield { name, read: () => [data] };
      else throw new Error('unknown compression');
    }
    at = extraEnd + file.readUInt16LE(at + 32);
  }
}

/** Some programs write the sizes to the ZIP64 field (0x0001) even in a small file. */
function compressedSize(file: Buffer, entry: number, extra: number, extraEnd: number): number {
  const size = file.readUInt32LE(entry + 20);
  if (size !== 0xffffffff) return size;
  while (file.readUInt16LE(extra) !== 0x0001) {
    extra += 4 + file.readUInt16LE(extra + 2);
    if (extra >= extraEnd) throw new Error('no ZIP64 size');
  }
  // The field holds only the sizes the entry leaves out, the expanded one first.
  const expandedLeftOut = file.readUInt32LE(entry + 24) === 0xffffffff;
  return Number(file.readBigUInt64LE(extra + 4 + (expandedLeftOut ? 8 : 0)));
}

/** Compressed bytes expanded at a time. They grow at most 1,032 times, so one step is under 5 MB. */
const STEP = 4096;

function* inflate(data: Uint8Array): Generator<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const stream = new Inflate((chunk) => chunks.push(chunk));
  for (let at = 0; at < data.length; at += STEP) {
    stream.push(data.subarray(at, at + STEP), at + STEP >= data.length);
    yield* chunks.splice(0);
  }
}
