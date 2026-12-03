import { createArrayCursor, toDocId } from '../../data/inverted-index/public-api.js';
import {
  LiveDocs,
  SegmentedIndex,
  buildSegment,
  resolveMergePolicy,
  toLocalDocId,
  type IMergePolicyOptions,
  type ISegmentEntry,
  type Segment,
} from '../../data/segmented-index/public-api.js';
import type { BinaryReader } from './binary-reader.js';
import { deltaEncode } from './delta.js';
import { CorruptedIndexError } from './errors.js';
import {
  INDEX_FORMAT_VERSION,
  assertAtEnd,
  decodeGaps,
  readCount,
  readIndexBody,
  readIndexFile,
  writeIndexBody,
  writeIndexFile,
} from './index-serializer.js';
import type { ISerializableIndex, ISerializableSegmentedIndex } from './types.js';

const SEGMENTED_INDEX_FORMAT_VERSION = 2;

function asSerializable(segment: Segment): ISerializableIndex {
  return {
    documentCount: segment.size,
    getDocument: (docId) => segment.getDocument(toLocalDocId(docId)),
    terms: () => segment.terms(),
    getPostings: (term) =>
      createArrayCursor(
        segment.getPostings(term).map((posting) => ({
          docId: toDocId(posting.localDocId),
          positions: posting.positions,
        })),
      ),
  };
}

export function serializeSegmentedIndex(index: ISerializableSegmentedIndex): Uint8Array {
  return writeIndexFile(SEGMENTED_INDEX_FORMAT_VERSION, (writer) => {
    writer.writeVarint(index.segments.length);
    for (const { segment, liveDocs } of index.segments) {
      writeIndexBody(writer, asSerializable(segment));
      writer.writeVarint(liveDocs.deletedCount);
      writer.writeVarints(deltaEncode(liveDocs.deletedIds()));
    }
  });
}

function readSingleSegment(reader: BinaryReader): ISegmentEntry[] {
  const documents = readIndexBody(reader);
  assertAtEnd(reader);
  if (documents.length === 0) {
    return [];
  }
  const segment = buildSegment(documents);
  return [{ segment, liveDocs: LiveDocs.allLive(segment.size) }];
}

function readSegment(reader: BinaryReader, index: number): ISegmentEntry {
  const documents = readIndexBody(reader);
  if (documents.length === 0) {
    throw new CorruptedIndexError(`segment ${index} is empty`);
  }

  const deletedCount = readCount(reader, 'deleted document count');
  const deleted = decodeGaps(
    reader.readVarints(deletedCount),
    `invalid deleted documents of segment ${index}`,
  );

  const segment = buildSegment(documents);
  const liveDocs = LiveDocs.fromDeleted(segment.size, deleted);
  if (liveDocs.liveCount === 0) {
    throw new CorruptedIndexError(`segment ${index} has no live documents`);
  }
  return { segment, liveDocs };
}

function readSegments(reader: BinaryReader): ISegmentEntry[] {
  const count = readCount(reader, 'segment count');
  const segments: ISegmentEntry[] = [];
  for (let s = 0; s < count; s += 1) {
    segments.push(readSegment(reader, s));
  }
  assertAtEnd(reader);
  return segments;
}

export function deserializeSegmentedIndex(
  bytes: Uint8Array,
  options: IMergePolicyOptions = {},
): SegmentedIndex {
  const policy = resolveMergePolicy(options);

  return readIndexFile(bytes, [INDEX_FORMAT_VERSION, SEGMENTED_INDEX_FORMAT_VERSION], (reader, version) => {
    const segments = version === INDEX_FORMAT_VERSION ? readSingleSegment(reader) : readSegments(reader);
    return new SegmentedIndex(policy, segments);
  });
}
