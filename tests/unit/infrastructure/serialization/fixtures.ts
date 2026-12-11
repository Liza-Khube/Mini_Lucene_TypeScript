import { InvertedIndex, type IToken } from '../../../../src/data/inverted-index/public-api.js';
import { writeIndexBody, writeIndexFile } from '../../../../src/infrastructure/serialization/index-serializer.js';
import {
  BinaryWriter,
  INDEX_FILE_MAGIC,
  INDEX_FORMAT_VERSION,
  crc32,
  decodeVarint,
  type ISerializableIndex,
} from '../../../../src/infrastructure/serialization/public-api.js';

export type DocSpec = readonly [source: string, tokens: readonly IToken[]];

export interface IRawDocument {
  readonly source: string;
  readonly length: number;
}

export interface IRawPosting {
  readonly tf?: number;
  readonly positionGaps: readonly number[];
}

export interface IRawTerm {
  readonly term: string;
  readonly df?: number;
  readonly docIdGaps: readonly number[];
  readonly postings: readonly IRawPosting[];
}

export interface IRawIndex {
  readonly documentCount?: number;
  readonly documents: readonly IRawDocument[];
  readonly termCount?: number;
  readonly terms: readonly IRawTerm[];
}

export const tokens = (...pairs: ReadonlyArray<readonly [term: string, position: number]>): IToken[] =>
  pairs.map(([term, position]) => ({ term, position }));

export const indexOf = (docs: readonly DocSpec[]): InvertedIndex => {
  const index = new InvertedIndex();
  for (const [source, docTokens] of docs) {
    index.addDocument(source, docTokens);
  }
  return index;
};

export const serializeIndex = (index: ISerializableIndex): Uint8Array =>
  writeIndexFile(INDEX_FORMAT_VERSION, (writer) => writeIndexBody(writer, index));

export const varint = (...values: number[]): number[] => {
  const writer = new BinaryWriter();
  writer.writeVarints(values);
  return [...writer.view()];
};

export const decodeVarints = (bytes: Uint8Array): number[] => {
  const values: number[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const { value, nextOffset } = decodeVarint(bytes, offset);
    values.push(value);
    offset = nextOffset;
  }
  return values;
};

export const utf8 = (text: string): number[] => {
  const bytes = new TextEncoder().encode(text);
  return [...varint(bytes.length), ...bytes];
};

export const crcBytesLE = (payload: Uint8Array): number[] => {
  const crc = crc32(payload);
  return [crc & 0xff, (crc >>> 8) & 0xff, (crc >>> 16) & 0xff, (crc >>> 24) & 0xff];
};

export const withEnvelope = (
  body: readonly number[],
  version: number = INDEX_FORMAT_VERSION,
): Uint8Array => {
  const payload = Uint8Array.from([...INDEX_FILE_MAGIC, version, ...body]);
  return Uint8Array.from([...payload, ...crcBytesLE(payload)]);
};

export const rawBody = (raw: IRawIndex): number[] => {
  const bytes: number[] = [...varint(raw.documentCount ?? raw.documents.length)];
  for (const doc of raw.documents) {
    bytes.push(...utf8(doc.source), ...varint(doc.length));
  }

  bytes.push(...varint(raw.termCount ?? raw.terms.length));
  for (const term of raw.terms) {
    bytes.push(...utf8(term.term), ...varint(term.df ?? term.docIdGaps.length));
    bytes.push(...varint(...term.docIdGaps));
    for (const posting of term.postings) {
      bytes.push(...varint(posting.tf ?? posting.positionGaps.length));
      bytes.push(...varint(...posting.positionGaps));
    }
  }

  return bytes;
};

export const rawIndexBytes = (raw: IRawIndex): Uint8Array => withEnvelope(rawBody(raw));

export const VALID_RAW_INDEX: IRawIndex = {
  documents: [{ source: 'a.txt', length: 2 }],
  terms: [
    { term: 'cat', docIdGaps: [0], postings: [{ positionGaps: [1] }] },
    { term: 'dog', docIdGaps: [0], postings: [{ positionGaps: [3] }] },
  ],
};

export const SAMPLE_DOCS: readonly DocSpec[] = [
  ['./docs/doc001.txt', tokens(['soup', 1], ['peopl', 3], ['eat', 4], ['warm', 5], ['soup', 6])],
  ['./docs/doc002.txt', tokens(['warm', 1], ['soup', 2], ['lunch', 4])],
  ['./docs/doc003.txt', tokens(['mani', 1], ['peopl', 2], ['gather', 3], ['peopl', 5], ['share', 6])],
  ['./docs/doc004.txt', []],
  ['./docs/doc005.txt', tokens(['peopl', 2], ['live', 130], ['peac', 20_000])],
];
