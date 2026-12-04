import { InvertedIndex, toDocId, type IToken } from '../../data/inverted-index/public-api.js';
import type { IIndexDocument } from '../../data/segmented-index/public-api.js';
import { BinaryReader } from './binary-reader.js';
import { BinaryWriter } from './binary-writer.js';
import { crc32 } from './crc32.js';
import { deltaDecode, deltaEncode } from './delta.js';
import { CorruptedIndexError } from './errors.js';
import type { ISerializableIndex } from './types.js';

export const INDEX_FILE_MAGIC: readonly number[] = Object.freeze([0x4d, 0x4c, 0x49, 0x58]);
export const INDEX_FORMAT_VERSION = 1;

const HEADER_LENGTH = INDEX_FILE_MAGIC.length + 1;
const CHECKSUM_LENGTH = 4;
const MIN_INDEX_LENGTH = HEADER_LENGTH + CHECKSUM_LENGTH;

interface IStoredDocument {
  readonly source: string;
  readonly length: number;
}

function assertWellFormed(text: string, what: string): string {
  if (!text.isWellFormed()) {
    throw new RangeError(`Cannot serialize ${what} "${text}": it is not well-formed Unicode`);
  }
  return text;
}

function writeDocumentTable(writer: BinaryWriter, index: ISerializableIndex): void {
  writer.writeVarint(index.documentCount);
  for (let d = 0; d < index.documentCount; d += 1) {
    const document = index.getDocument(toDocId(d));
    // Stryker disable all: unreachable internal invariant
    if (document === undefined) {
      throw new Error(`Internal error: missing document info for docId ${d}`);
    }
    // Stryker restore all
    writer.writeString(assertWellFormed(document.source, 'source'));
    writer.writeVarint(document.length);
  }
}

function writeTerms(writer: BinaryWriter, index: ISerializableIndex): void {
  const terms = [...index.terms()].sort();
  writer.writeVarint(terms.length);

  for (const term of terms) {
    const postings = index.getPostings(term).toArray();
    writer.writeString(assertWellFormed(term, 'term'));
    writer.writeVarint(postings.length);
    writer.writeVarints(deltaEncode(postings.map((posting) => posting.docId)));
    for (const posting of postings) {
      writer.writeVarint(posting.positions.length);
      writer.writeVarints(deltaEncode(posting.positions));
    }
  }
}

export function writeIndexBody(writer: BinaryWriter, index: ISerializableIndex): void {
  writeDocumentTable(writer, index);
  writeTerms(writer, index);
}

export function writeIndexFile(version: number, writeBody: (writer: BinaryWriter) => void): Uint8Array {
  const writer = new BinaryWriter();
  writer.writeBytes(INDEX_FILE_MAGIC);
  writer.writeByte(version);
  writeBody(writer);
  writer.writeUint32LE(crc32(writer.view()));
  return writer.toUint8Array();
}

export function serializeIndex(index: ISerializableIndex): Uint8Array {
  return writeIndexFile(INDEX_FORMAT_VERSION, (writer) => writeIndexBody(writer, index));
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  let value = 0;
  for (let i = CHECKSUM_LENGTH - 1; i >= 0; i -= 1) {
    value = value * 256 + bytes[offset + i]!;
  }
  return value;
}

function verifyEnvelope(bytes: Uint8Array, versions: readonly number[]): Uint8Array {
  if (bytes.length < MIN_INDEX_LENGTH) {
    throw new CorruptedIndexError(`file is too short (${bytes.length} bytes)`);
  }

  for (let i = 0; i < INDEX_FILE_MAGIC.length; i += 1) {
    if (bytes[i] !== INDEX_FILE_MAGIC[i]) {
      throw new CorruptedIndexError('not a Mini-Lucene index file (bad magic number)');
    }
  }

  const version = bytes[INDEX_FILE_MAGIC.length]!;
  if (!versions.includes(version)) {
    throw new CorruptedIndexError(
      `unsupported format version ${version} (expected ${versions.join(' or ')})`,
    );
  }

  const payloadEnd = bytes.length - CHECKSUM_LENGTH;
  const payload = bytes.subarray(0, payloadEnd);
  if (crc32(payload) !== readUint32LE(bytes, payloadEnd)) {
    throw new CorruptedIndexError('checksum mismatch');
  }

  return payload;
}

export function readCount(reader: BinaryReader, what: string): number {
  const count = reader.readVarint();
  if (count > reader.remaining) {
    throw new CorruptedIndexError(`${what} ${count} exceeds the remaining data`);
  }
  return count;
}

export function decodeGaps(gaps: readonly number[], context: string): number[] {
  try {
    return deltaDecode(gaps);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CorruptedIndexError(`${context}: ${detail}`, { cause: error });
  }
}

function readDocumentTable(reader: BinaryReader): IStoredDocument[] {
  const count = readCount(reader, 'document count');
  const documents: IStoredDocument[] = [];
  for (let d = 0; d < count; d += 1) {
    const source = reader.readString();
    const length = reader.readVarint();
    documents.push({ source, length });
  }
  return documents;
}

function readTerms(reader: BinaryReader, documentTokens: readonly IToken[][]): void {
  const count = readCount(reader, 'term count');
  let previousTerm: string | undefined;

  for (let t = 0; t < count; t += 1) {
    const term = reader.readString();
    if (previousTerm !== undefined && !(previousTerm < term)) {
      throw new CorruptedIndexError(`term "${term}" is out of order or duplicated`);
    }
    previousTerm = term;

    const documentFrequency = readCount(reader, 'document frequency');
    if (documentFrequency === 0) {
      throw new CorruptedIndexError(`term "${term}" has an empty posting list`);
    }

    const docIds = decodeGaps(
      reader.readVarints(documentFrequency),
      `invalid document ids for term "${term}"`,
    );
    for (const docId of docIds) {
      const tokens = documentTokens[docId];
      if (tokens === undefined) {
        throw new CorruptedIndexError(`term "${term}" refers to unknown document ${docId}`);
      }

      const termFrequency = readCount(reader, 'term frequency');
      if (termFrequency === 0) {
        throw new CorruptedIndexError(`term "${term}" has zero frequency in document ${docId}`);
      }

      const positions = decodeGaps(
        reader.readVarints(termFrequency),
        `invalid positions for term "${term}" in document ${docId}`,
      );
      for (const position of positions) {
        tokens.push({ term, position });
      }
    }
  }
}

function toIndexDocuments(
  documents: readonly IStoredDocument[],
  documentTokens: readonly IToken[][],
): IIndexDocument[] {
  return documents.map((document, docId) => {
    const tokens = documentTokens[docId]!.sort((a, b) => a.position - b.position);
    if (tokens.length !== document.length) {
      throw new CorruptedIndexError(
        `document ${docId} declares length ${document.length} but has ${tokens.length} indexed tokens`,
      );
    }
    return { source: document.source, tokens };
  });
}

export function readIndexBody(reader: BinaryReader): IIndexDocument[] {
  const documents = readDocumentTable(reader);
  const documentTokens = documents.map((): IToken[] => []);
  readTerms(reader, documentTokens);
  return toIndexDocuments(documents, documentTokens);
}

export function assertAtEnd(reader: BinaryReader): void {
  if (!reader.isAtEnd) {
    throw new CorruptedIndexError(`unexpected trailing data at offset ${reader.position}`);
  }
}

export function readIndexFile<T>(
  bytes: Uint8Array,
  versions: readonly number[],
  readBody: (reader: BinaryReader, version: number) => T,
): T {
  const payload = verifyEnvelope(bytes, versions);

  try {
    return readBody(new BinaryReader(payload, HEADER_LENGTH), payload[INDEX_FILE_MAGIC.length]!);
  } catch (error: unknown) {
    if (error instanceof CorruptedIndexError) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new CorruptedIndexError(detail, { cause: error });
  }
}

export function deserializeIndex(bytes: Uint8Array): InvertedIndex {
  return readIndexFile(bytes, [INDEX_FORMAT_VERSION], (reader) => {
    const documents = readIndexBody(reader);
    assertAtEnd(reader);

    const index = new InvertedIndex();
    for (const { source, tokens } of documents) {
      index.addDocument(source, tokens);
    }
    return index;
  });
}
