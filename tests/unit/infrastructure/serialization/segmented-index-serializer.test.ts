import { describe, expect, test } from 'vitest';
import {
  DuplicateSourceError,
  InvalidTokenPositionError,
} from '../../../../src/data/inverted-index/public-api.js';
import { SegmentedIndex } from '../../../../src/data/segmented-index/public-api.js';
import { assertSegmentedIndexConsistent } from '../../../../src/data/segmented-index/consistency.js';
import {
  CorruptedIndexError,
  deserializeSegmentedIndex,
  serializeSegmentedIndex,
} from '../../../../src/infrastructure/serialization/public-api.js';
import { batch, rebuiltIndex, viewSnapshot, type DocSpec } from '../../data/segmented-index/fixtures.js';
import {
  VALID_RAW_INDEX,
  crcBytesLE,
  rawBody,
  serializeIndex,
  varint,
  withEnvelope,
  type IRawIndex,
} from './fixtures.js';

const MAGIC = [0x4d, 0x4c, 0x49, 0x58];
const FORMAT_VERSION = 2;

interface IRawSegment {
  readonly body: IRawIndex;
  readonly deletedGaps?: readonly number[];
  readonly deletedCount?: number;
}

const segmentedBytes = (segments: readonly IRawSegment[], segmentCount = segments.length): Uint8Array =>
  withEnvelope(
    [
      ...varint(segmentCount),
      ...segments.flatMap((segment) => [
        ...rawBody(segment.body),
        ...varint(segment.deletedCount ?? segment.deletedGaps?.length ?? 0),
        ...varint(...(segment.deletedGaps ?? [])),
      ]),
    ],
    FORMAT_VERSION,
  );

const TWO_DOCS: IRawIndex = {
  documents: [
    { source: 'a.txt', length: 1 },
    { source: 'b.txt', length: 1 },
  ],
  terms: [
    { term: 'cat', docIdGaps: [0], postings: [{ positionGaps: [1] }] },
    { term: 'dog', docIdGaps: [1], postings: [{ positionGaps: [1] }] },
  ],
};

const segmentSizes = (index: SegmentedIndex): Array<[size: number, deleted: readonly number[]]> =>
  index.segments.map(({ segment, liveDocs }) => [segment.size, [...liveDocs.deletedIds()]]);

const buildIndex = (...batches: ReadonlyArray<readonly DocSpec[]>): SegmentedIndex => {
  const index = new SegmentedIndex();
  for (const docs of batches) {
    index.addBatch(batch(...docs));
  }
  return index;
};

const sampleIndex = (): SegmentedIndex => {
  const index = buildIndex(
    [
      ['a.txt', 'cat dog cat'],
      ['b.txt', 'dog'],
      ['c.txt', 'owl'],
    ],
    [
      ['d.txt', 'cat fox'],
      ['e.txt', ''],
    ],
  );
  index.delete('b.txt');
  return index;
};

const catchError = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected function to throw');
};

const expectCorrupted = (bytes: Uint8Array, message: string): unknown => {
  const error = catchError(() => deserializeSegmentedIndex(bytes));

  expect(error).toBeInstanceOf(CorruptedIndexError);
  expect(error).toMatchObject({ message: `Corrupted index data: ${message}` });
  return error;
};

describe('Infrastructure SegmentedIndexSerializer', () => {
  describe('binary layout', () => {
    test('should serialize an empty index as header, a zero segment count and the checksum', () => {
      const payload = Uint8Array.from([...MAGIC, 0x02, 0x00]);

      const bytes = serializeSegmentedIndex(new SegmentedIndex());

      expect([...bytes]).toStrictEqual([...payload, ...crcBytesLE(payload)]);
      expect(bytes).toHaveLength(10);
    });

    test('should write each segment as a version 1 body followed by its tombstones', () => {
      const index = buildIndex(
        [['a.txt', 'cat']],
        [
          ['b.txt', 'dog'],
          ['c.txt', 'cat'],
          ['d.txt', 'owl'],
          ['e.txt', 'fox'],
        ],
      );
      index.delete('c.txt');
      index.delete('e.txt');

      expect([...serializeSegmentedIndex(index)]).toStrictEqual([
        ...segmentedBytes([
          {
            body: {
              documents: [{ source: 'a.txt', length: 1 }],
              terms: [{ term: 'cat', docIdGaps: [0], postings: [{ positionGaps: [1] }] }],
            },
          },
          {
            body: {
              documents: [
                { source: 'b.txt', length: 1 },
                { source: 'c.txt', length: 1 },
                { source: 'd.txt', length: 1 },
                { source: 'e.txt', length: 1 },
              ],
              terms: [
                { term: 'cat', docIdGaps: [1], postings: [{ positionGaps: [1] }] },
                { term: 'dog', docIdGaps: [0], postings: [{ positionGaps: [1] }] },
                { term: 'fox', docIdGaps: [3], postings: [{ positionGaps: [1] }] },
                { term: 'owl', docIdGaps: [2], postings: [{ positionGaps: [1] }] },
              ],
            },
            deletedGaps: [1, 2],
          },
        ]),
      ]);
    });

    test('should produce identical bytes for an index and its reloaded copy', () => {
      const bytes = serializeSegmentedIndex(sampleIndex());

      expect(serializeSegmentedIndex(deserializeSegmentedIndex(bytes))).toStrictEqual(bytes);
    });

    test('should not change the index while serializing', () => {
      const index = sampleIndex();
      const segments = index.segments;

      serializeSegmentedIndex(index);

      expect(index.segments).toBe(segments);
      expect(index.deletedCount).toBe(1);
    });
  });

  describe('round trip', () => {
    test('should restore the same segments and tombstones', () => {
      const restored = deserializeSegmentedIndex(serializeSegmentedIndex(sampleIndex()));

      expect(segmentSizes(restored)).toStrictEqual([
        [3, [1]],
        [2, []],
      ]);
      assertSegmentedIndexConsistent(restored);
      expect(viewSnapshot(restored.reader)).toStrictEqual(viewSnapshot(sampleIndex().reader));
    });

    test('should restore an empty index', () => {
      const restored = deserializeSegmentedIndex(serializeSegmentedIndex(new SegmentedIndex()));

      expect(restored.segmentCount).toBe(0);
      expect(restored.reader.documentCount).toBe(0);
    });

    test('should restore an index whose deleted source was added again', () => {
      const index = buildIndex([['a.txt', 'cat'], ['b.txt', 'dog']]);
      index.delete('a.txt');
      index.addBatch(batch(['a.txt', 'fox']));

      const restored = deserializeSegmentedIndex(serializeSegmentedIndex(index));

      expect(viewSnapshot(restored.reader)).toStrictEqual(
        viewSnapshot(rebuiltIndex([['b.txt', 'dog'], ['a.txt', 'fox']])),
      );
      expect(restored.delete('a.txt')).toBe(true);
    });

    test('should not merge the restored segments, but use the given policy for later changes', () => {
      const index = buildIndex([['a.txt', 'cat']], [['b.txt', 'dog']], [['c.txt', 'owl']]);
      const bytes = serializeSegmentedIndex(index);

      const restored = deserializeSegmentedIndex(bytes, { mergeFactor: 2 });

      expect(restored.segmentCount).toBe(3);
      restored.addBatch(batch(['d.txt', 'fox']));
      expect(restored.segmentCount).toBe(1);
    });

    test('should reject invalid merge policy options before reading', () => {
      expect(() => deserializeSegmentedIndex(serializeSegmentedIndex(sampleIndex()), { mergeFactor: 1 })).toThrow(
        RangeError,
      );
    });
  });

  describe('version 1 files', () => {
    test('should load a version 1 file as one segment without tombstones', () => {
      const docs: DocSpec[] = [
        ['a.txt', 'cat dog cat'],
        ['b.txt', ''],
        ['c.txt', 'dog owl'],
      ];

      const restored = deserializeSegmentedIndex(serializeIndex(rebuiltIndex(docs)));

      expect(segmentSizes(restored)).toStrictEqual([[3, []]]);
      expect(viewSnapshot(restored.reader)).toStrictEqual(viewSnapshot(rebuiltIndex(docs)));
    });

    test('should load an empty version 1 file as an index without segments', () => {
      const restored = deserializeSegmentedIndex(serializeIndex(rebuiltIndex([])));

      expect(restored.segmentCount).toBe(0);
    });

    test('should report the errors of a damaged version 1 file', () => {
      expectCorrupted(
        withEnvelope([...rawBody(VALID_RAW_INDEX), 0x00]),
        'unexpected trailing data at offset 30',
      );
    });

    test('should keep DuplicateSourceError as the cause for a version 1 file with repeated sources', () => {
      const error = expectCorrupted(
        withEnvelope(
          rawBody({ documents: [{ source: 'a', length: 0 }, { source: 'a', length: 0 }], terms: [] }),
        ),
        'Document source "a" is already indexed',
      );

      expect(error).toMatchObject({ cause: expect.any(DuplicateSourceError) });
    });
  });

  describe('corrupted files', () => {
    test.each([0, 3, 255])('should reject format version %i', (version) => {
      expectCorrupted(withEnvelope(varint(0), version), `unsupported format version ${version} (expected 1 or 2)`);
    });

    test('should reject a file that is too short', () => {
      expectCorrupted(new Uint8Array(4), 'file is too short (4 bytes)');
    });

    test('should reject a bad magic number', () => {
      expectCorrupted(
        Uint8Array.from([0x6d, 0x6c, 0x69, 0x78, 2, 0, 0, 0, 0, 0]),
        'not a Mini-Lucene index file (bad magic number)',
      );
    });

    test('should reject a damaged checksum', () => {
      const bytes = serializeSegmentedIndex(sampleIndex());
      bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0x01;

      expectCorrupted(bytes, 'checksum mismatch');
    });

    test('should reject a body that ends before the segment count', () => {
      expectCorrupted(withEnvelope([], 2), 'Truncated varint at offset 5');
    });

    test('should reject a segment count larger than the remaining data', () => {
      expectCorrupted(segmentedBytes([], 3), 'segment count 3 exceeds the remaining data');
    });

    test('should reject a segment count that promises more segments than are written', () => {
      expectCorrupted(
        segmentedBytes([{ body: VALID_RAW_INDEX }, { body: TWO_DOCS }], 3),
        'Truncated varint at offset 65',
      );
    });

    test('should reject an empty segment', () => {
      expectCorrupted(
        segmentedBytes([{ body: VALID_RAW_INDEX }, { body: { documents: [], terms: [] } }]),
        'segment 1 is empty',
      );
    });

    test('should reject a segment in which every document is deleted', () => {
      expectCorrupted(segmentedBytes([{ body: TWO_DOCS, deletedGaps: [0, 1] }]), 'segment 0 has no live documents');
    });

    test('should reject a deleted document past the end of its segment', () => {
      const error = expectCorrupted(
        segmentedBytes([{ body: TWO_DOCS, deletedGaps: [2] }]),
        'Deleted document 2 is outside the segment of 2 documents',
      );

      expect(error).toMatchObject({ cause: expect.any(RangeError) });
    });

    test('should reject a repeated deleted document', () => {
      expectCorrupted(
        segmentedBytes([{ body: TWO_DOCS, deletedGaps: [0, 0] }]),
        'invalid deleted documents of segment 0: Gap at index 1 must be a positive safe integer, got 0',
      );
    });

    test('should reject a deleted count larger than the remaining data', () => {
      expectCorrupted(
        segmentedBytes([{ body: TWO_DOCS, deletedCount: 5, deletedGaps: [] }]),
        'deleted document count 5 exceeds the remaining data',
      );
    });

    test('should reject two live documents with the same source and keep DuplicateSourceError as the cause', () => {
      const error = expectCorrupted(
        segmentedBytes([{ body: VALID_RAW_INDEX }, { body: VALID_RAW_INDEX }]),
        'Document source "a.txt" is already indexed',
      );

      expect(error).toMatchObject({ cause: expect.any(DuplicateSourceError) });
    });

    test('should accept the same source when one of the copies is deleted', () => {
      const restored = deserializeSegmentedIndex(
        segmentedBytes([{ body: TWO_DOCS, deletedGaps: [0] }, { body: VALID_RAW_INDEX }]),
      );

      expect(restored.reader.documentCount).toBe(2);
    });

    test('should reject a document whose length does not match its tokens', () => {
      expectCorrupted(
        segmentedBytes([
          {
            body: {
              documents: [{ source: 'a.txt', length: 3 }],
              terms: [{ term: 'cat', docIdGaps: [0], postings: [{ positionGaps: [1] }] }],
            },
          },
        ]),
        'document 0 declares length 3 but has 1 indexed tokens',
      );
    });

    test('should reject position 0 inside a segment and keep InvalidTokenPositionError as the cause', () => {
      const error = catchError(() =>
        deserializeSegmentedIndex(
          segmentedBytes([
            {
              body: {
                documents: [{ source: 'a.txt', length: 1 }],
                terms: [{ term: 'cat', docIdGaps: [0], postings: [{ positionGaps: [0] }] }],
              },
            },
          ]),
        ),
      );

      expect(error).toBeInstanceOf(CorruptedIndexError);
      expect(error).toMatchObject({ cause: expect.any(InvalidTokenPositionError) });
    });

    test('should reject data after the last segment', () => {
      const bytes = withEnvelope([...varint(1), ...rawBody(VALID_RAW_INDEX), ...varint(0), 0x00], 2);

      expectCorrupted(bytes, 'unexpected trailing data at offset 32');
    });

    test('should reject every truncation of a valid file', () => {
      const bytes = serializeSegmentedIndex(sampleIndex());

      for (let length = 0; length < bytes.length; length += 1) {
        expect(() => deserializeSegmentedIndex(bytes.subarray(0, length))).toThrow(CorruptedIndexError);
      }
    });

    test('should reject every single-byte corruption of a valid file', () => {
      const bytes = serializeSegmentedIndex(sampleIndex());

      for (let i = 0; i < bytes.length; i += 1) {
        const corrupted = Uint8Array.from(bytes);
        corrupted[i] = corrupted[i]! ^ 0xff;

        expect(() => deserializeSegmentedIndex(corrupted)).toThrow(CorruptedIndexError);
      }
    });
  });
});
