import { describe, expect, test } from 'vitest';
import {
  DuplicateSourceError,
  InvalidTokenPositionError,
  InvertedIndex,
  toDocId,
} from '../../../../src/data/inverted-index/public-api.js';
import { SegmentedIndex } from '../../../../src/data/segmented-index/public-api.js';
import { assertSegmentedIndexConsistent } from '../../../../src/data/segmented-index/consistency.js';
import {
  CorruptedIndexError,
  INDEX_FILE_MAGIC,
  MalformedDataError,
  INDEX_FORMAT_VERSION,
  deserializeSegmentedIndex,
} from '../../../../src/infrastructure/serialization/public-api.js';
import { viewSnapshot } from '../../data/segmented-index/fixtures.js';
import {
  SAMPLE_DOCS,
  VALID_RAW_INDEX,
  crcBytesLE,
  indexOf,
  rawIndexBytes,
  serializeIndex,
  tokens,
  utf8,
  varint,
  withEnvelope,
  type IRawIndex,
} from './fixtures.js';

const MAGIC = [0x4d, 0x4c, 0x49, 0x58];

const roundTrip = (index: InvertedIndex): SegmentedIndex => deserializeSegmentedIndex(serializeIndex(index));

const catchError = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected function to throw');
};

describe('Infrastructure IndexSerializer', () => {
  describe('constants', () => {
    test('should use the ASCII magic number "MLIX"', () => {
      expect([...INDEX_FILE_MAGIC]).toStrictEqual(MAGIC);
      expect(String.fromCharCode(...INDEX_FILE_MAGIC)).toBe('MLIX');
    });

    test('should start at format version 1', () => {
      expect(INDEX_FORMAT_VERSION).toBe(1);
    });

    test('should expose an immutable magic number', () => {
      expect(Object.isFrozen(INDEX_FILE_MAGIC)).toBe(true);
    });
  });

  describe('binary layout', () => {
    test('should serialize an empty index as header, two zero counts, and the checksum', () => {
      const payload = Uint8Array.from([...MAGIC, 0x01, 0x00, 0x00]);

      const bytes = serializeIndex(new InvertedIndex());

      expect(bytes).toBeInstanceOf(Uint8Array);
      expect([...bytes]).toStrictEqual([...payload, ...crcBytesLE(payload)]);
      expect(bytes).toHaveLength(11);
    });

    test('should write the document table and terms in UTF-16 order with delta-encoded positions', () => {
      const index = indexOf([['a.txt', tokens(['dog', 1], ['cat', 3])]]);
      const payload = Uint8Array.from([
        ...MAGIC,
        0x01,
        0x01, // document count
        0x05, 0x61, 0x2e, 0x74, 0x78, 0x74, // "a.txt"
        0x02, // document length
        0x02, // term count
        0x03, 0x63, 0x61, 0x74, // "cat"
        0x01, // df
        0x00, // docId 0
        0x01, // tf
        0x03, // position 3
        0x03, 0x64, 0x6f, 0x67, // "dog"
        0x01, // df
        0x00, // docId 0
        0x01, // tf
        0x01, // position 1
      ]);

      expect([...serializeIndex(index)]).toStrictEqual([...payload, ...crcBytesLE(payload)]);
    });

    test('should delta-encode document ids and positions as varints', () => {
      const index = indexOf([
        ['a', tokens(['cat', 1])],
        ['b', []],
        ['c', tokens(['cat', 2], ['cat', 130])],
      ]);
      const payload = Uint8Array.from([
        ...MAGIC,
        0x01,
        0x03, // document count
        0x01, 0x61, 0x01, // "a", length 1
        0x01, 0x62, 0x00, // "b", length 0
        0x01, 0x63, 0x02, // "c", length 2
        0x01, // term count
        0x03, 0x63, 0x61, 0x74, // "cat"
        0x02, // df
        0x00, 0x02, // docIds 0, 2 as gaps 0, 2
        0x01, 0x01, // doc 0: tf 1, position 1
        0x02, 0x02, 0x80, 0x01, // doc 2: tf 2, positions 2, 130 as gaps 2, 128
      ]);

      expect([...serializeIndex(index)]).toStrictEqual([...payload, ...crcBytesLE(payload)]);
    });

    test('should prefix sources with their UTF-8 byte length, not their character length', () => {
      const source = './документи/файл.txt';
      const index = indexOf([[source, []]]);
      const encoded = new TextEncoder().encode(source);

      const bytes = serializeIndex(index);

      expect(encoded.length).toBeGreaterThan(source.length);
      expect([...bytes.subarray(6, 6 + 1 + encoded.length)]).toStrictEqual(utf8(source));
    });

    test('should end with the little-endian CRC-32 of everything before it', () => {
      const bytes = serializeIndex(indexOf(SAMPLE_DOCS));
      const payload = bytes.subarray(0, bytes.length - 4);

      expect([...bytes.subarray(bytes.length - 4)]).toStrictEqual(crcBytesLE(payload));
    });

    test('should compress dense large positions to about one byte each', () => {
      const positions = Array.from({ length: 1000 }, (_, i) => 1000 + i);
      const index = indexOf([['big.txt', positions.map((position) => ({ term: 'w', position }))]]);

      const bytes = serializeIndex(index);

      expect(bytes.length).toBeGreaterThan(1000);
      expect(bytes.length).toBeLessThan(1100);
    });
  });

  describe('determinism', () => {
    test('should produce identical bytes for repeated serialization of the same index', () => {
      const index = indexOf(SAMPLE_DOCS);

      expect(serializeIndex(index)).toStrictEqual(serializeIndex(index));
    });

    test('should produce identical bytes for two indexes built from the same documents', () => {
      expect(serializeIndex(indexOf(SAMPLE_DOCS))).toStrictEqual(serializeIndex(indexOf(SAMPLE_DOCS)));
    });

    test('should re-serialize a loaded index to exactly the same bytes', () => {
      const bytes = serializeIndex(indexOf(SAMPLE_DOCS));

      expect(serializeIndex(deserializeSegmentedIndex(bytes).reader)).toStrictEqual(bytes);
    });

    test('should not mutate the index while serializing', () => {
      const index = indexOf(SAMPLE_DOCS);
      const before = viewSnapshot(index);

      serializeIndex(index);

      expect(viewSnapshot(index)).toStrictEqual(before);
    });
  });

  describe('round trip (save -> load)', () => {
    test('should restore an empty index', () => {
      const loaded = roundTrip(new InvertedIndex());

      expect(loaded).toBeInstanceOf(SegmentedIndex);
      expect(loaded.segmentCount).toBe(0);
      expect(viewSnapshot(loaded.reader)).toStrictEqual(viewSnapshot(new InvertedIndex()));
    });

    test('should restore documents, terms, postings and statistics, and list the terms in sorted order', () => {
      const index = indexOf(SAMPLE_DOCS);

      const loaded = roundTrip(index);

      expect(viewSnapshot(loaded.reader)).toStrictEqual(viewSnapshot(index));
      expect([...loaded.reader.terms()]).toStrictEqual([...index.terms()].sort());
    });

    test('should restore an index that passes the consistency check', () => {
      expect(() => assertSegmentedIndexConsistent(roundTrip(indexOf(SAMPLE_DOCS)))).not.toThrow();
    });

    test('should keep the DocId -> source, length table including empty documents', () => {
      const loaded = roundTrip(indexOf(SAMPLE_DOCS)).reader;

      expect(loaded.getDocument(toDocId(3))).toStrictEqual({
        docId: 3,
        source: './docs/doc004.txt',
        length: 0,
      });
      expect(loaded.getDocument(toDocId(4))).toStrictEqual({
        docId: 4,
        source: './docs/doc005.txt',
        length: 3,
      });
      expect(loaded.getDocument(toDocId(5))).toBeUndefined();
    });

    test('should keep position gaps left by stop words and very large positions', () => {
      const index = indexOf([['gaps.txt', tokens(['a', 1], ['b', 1000], ['c', 100_000], ['a', 2 ** 32])]]);

      const loaded = roundTrip(index).reader;

      expect(loaded.getPositions('a', toDocId(0)).toArray()).toStrictEqual([1, 2 ** 32]);
      expect(loaded.getPositions('b', toDocId(0)).toArray()).toStrictEqual([1000]);
      expect(loaded.getPositions('c', toDocId(0)).toArray()).toStrictEqual([100_000]);
    });

    test('should restore an index with many documents and large document ids', () => {
      const docs = Array.from({ length: 300 }, (_, i) => [
        `doc${String(i).padStart(3, '0')}.txt`,
        i % 7 === 0 ? tokens(['rare', 1], ['common', 2]) : tokens(['common', 1]),
      ] as const);
      const index = indexOf(docs);

      const loaded = roundTrip(index).reader;

      expect(viewSnapshot(loaded)).toStrictEqual(viewSnapshot(index));
      expect(loaded.getDocumentFrequency('rare')).toBe(43);
      expect(loaded.getDocumentFrequency('common')).toBe(300);
    });

    test.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
      'should handle the term and source "%s" that collide with Object.prototype members',
      (word) => {
        const index = indexOf([[word, tokens([word, 1])]]);

        const loaded = roundTrip(index).reader;

        expect(viewSnapshot(loaded)).toStrictEqual(viewSnapshot(index));
        expect(loaded.getDocumentFrequency(word)).toBe(1);
      },
    );

    test.each([
      { name: 'Cyrillic', source: './документи/файл.txt' },
      { name: 'emoji', source: './docs/😀.txt' },
      { name: 'a leading byte order mark', source: '\uFEFFdoc.txt' },
      { name: 'an empty string', source: '' },
      { name: 'Windows separators', source: 'C:\\docs\\a.txt' },
      { name: 'a NUL character', source: 'a\u0000b.txt' },
    ])('should restore a source with $name exactly', ({ source }) => {
      const loaded = roundTrip(indexOf([[source, tokens(['x', 1])]])).reader;

      expect(loaded.getDocument(toDocId(0))?.source).toBe(source);
    });

    test('should return a new index independent from the original', () => {
      const index = indexOf(SAMPLE_DOCS);
      const loaded = roundTrip(index);

      loaded.addBatch([{ source: 'extra.txt', tokens: tokens(['soup', 1]) }]);

      expect(loaded.reader.documentCount).toBe(index.documentCount + 1);
      expect(index.documentCount).toBe(SAMPLE_DOCS.length);
      expect(index.getDocumentFrequency('soup')).toBe(2);
    });

    test('should return an index that accepts new documents with the next DocId', () => {
      const loaded = roundTrip(indexOf(SAMPLE_DOCS));

      loaded.addBatch([{ source: 'next.txt', tokens: tokens(['new', 1]) }]);

      expect(loaded.reader.getDocument(toDocId(SAMPLE_DOCS.length))?.source).toBe('next.txt');
      expect(() => loaded.addBatch([{ source: './docs/doc001.txt', tokens: [] }])).toThrow(DuplicateSourceError);
    });

    test('should read bytes from a subarray view with a non-zero byteOffset', () => {
      const bytes = serializeIndex(indexOf(SAMPLE_DOCS));
      const buffer = new Uint8Array(bytes.length + 10);
      buffer.set(bytes, 7);

      const loaded = deserializeSegmentedIndex(buffer.subarray(7, 7 + bytes.length));

      expect(viewSnapshot(loaded.reader)).toStrictEqual(viewSnapshot(indexOf(SAMPLE_DOCS)));
    });

    test('should accept a Node.js Buffer', () => {
      const bytes = serializeIndex(indexOf(SAMPLE_DOCS));

      const loaded = deserializeSegmentedIndex(Buffer.from(bytes));

      expect(viewSnapshot(loaded.reader)).toStrictEqual(viewSnapshot(indexOf(SAMPLE_DOCS)));
    });

    test('should not modify the input bytes', () => {
      const bytes = serializeIndex(indexOf(SAMPLE_DOCS));
      const copy = Uint8Array.from(bytes);

      deserializeSegmentedIndex(bytes);

      expect(bytes).toStrictEqual(copy);
    });

    test('should load a hand-built file that follows the format', () => {
      const loaded = deserializeSegmentedIndex(rawIndexBytes(VALID_RAW_INDEX));

      expect(viewSnapshot(loaded.reader)).toStrictEqual(
        viewSnapshot(indexOf([['a.txt', tokens(['cat', 1], ['dog', 3])]])),
      );
    });

    test.each([300, 5000])('should restore a source of %i characters (longer than the initial buffer)', (length) => {
      const source = `${'x'.repeat(length - 4)}.txt`;

      const loaded = roundTrip(indexOf([[source, tokens(['cat', 1])]])).reader;

      expect(loaded.getDocument(toDocId(0))?.source).toBe(source);
    });
  });

  describe('serialization errors', () => {
    test('should throw RangeError for a source that is not well-formed Unicode', () => {
      const index = indexOf([['\uD800.txt', []]]);

      expect(() => serializeIndex(index)).toThrow(RangeError);
      expect(() => serializeIndex(index)).toThrow(
        'Cannot serialize source "\uD800.txt": it is not well-formed Unicode',
      );
    });

    test('should throw RangeError for a term that is not well-formed Unicode', () => {
      const index = indexOf([['a.txt', tokens(['\uDC00', 1])]]);

      expect(() => serializeIndex(index)).toThrow(RangeError);
      expect(() => serializeIndex(index)).toThrow(
        'Cannot serialize term "\uDC00": it is not well-formed Unicode',
      );
    });
  });

  describe('corrupted files: envelope', () => {
    test.each([0, 1, 4, 8])('should reject %i bytes as too short', (length) => {
      const bytes = new Uint8Array(length);

      expect(() => deserializeSegmentedIndex(bytes)).toThrow(CorruptedIndexError);
      expect(() => deserializeSegmentedIndex(bytes)).toThrow(
        `Corrupted index data: file is too short (${length} bytes)`,
      );
    });

    test.each([
      { name: 'a plain text file', bytes: new TextEncoder().encode('people eat warm soup\n') },
      { name: 'a ZIP header', bytes: Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0, 0]) },
      { name: 'lowercase magic', bytes: Uint8Array.from([0x6d, 0x6c, 0x69, 0x78, 1, 0, 0, 0, 0, 0, 0]) },
    ])('should reject $name with a bad magic number', ({ bytes }) => {
      expect(() => deserializeSegmentedIndex(bytes)).toThrow(CorruptedIndexError);
      expect(() => deserializeSegmentedIndex(bytes)).toThrow(
        'Corrupted index data: not a Mini-Lucene index file (bad magic number)',
      );
    });

    test.each([0, 3, 255])('should reject unsupported format version %i', (version) => {
      const bytes = withEnvelope(varint(0, 0), version);

      expect(() => deserializeSegmentedIndex(bytes)).toThrow(CorruptedIndexError);
      expect(() => deserializeSegmentedIndex(bytes)).toThrow(
        `Corrupted index data: unsupported format version ${version} (expected 1 or 2)`,
      );
    });

    test('should reject a flipped bit in the body with a checksum mismatch', () => {
      const bytes = serializeIndex(indexOf(SAMPLE_DOCS));
      bytes[10] = bytes[10]! ^ 0x01;

      expect(() => deserializeSegmentedIndex(bytes)).toThrow(CorruptedIndexError);
      expect(() => deserializeSegmentedIndex(bytes)).toThrow('Corrupted index data: checksum mismatch');
    });

    test('should reject a damaged checksum', () => {
      const bytes = serializeIndex(indexOf(SAMPLE_DOCS));
      bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0x80;

      expect(() => deserializeSegmentedIndex(bytes)).toThrow('Corrupted index data: checksum mismatch');
    });

    test('should reject every single-byte corruption of a valid file', () => {
      const bytes = serializeIndex(indexOf(SAMPLE_DOCS));

      for (let i = 0; i < bytes.length; i += 1) {
        const corrupted = Uint8Array.from(bytes);
        corrupted[i] = corrupted[i]! ^ 0xff;

        expect(() => deserializeSegmentedIndex(corrupted)).toThrow(CorruptedIndexError);
      }
    });

    test('should reject every truncation of a valid file', () => {
      const bytes = serializeIndex(indexOf(SAMPLE_DOCS));

      for (let length = 0; length < bytes.length; length += 1) {
        expect(() => deserializeSegmentedIndex(bytes.subarray(0, length))).toThrow(CorruptedIndexError);
      }
    });

    test('should reject a valid file with extra bytes appended', () => {
      const bytes = serializeIndex(indexOf(SAMPLE_DOCS));

      expect(() => deserializeSegmentedIndex(Uint8Array.from([...bytes, 0x00]))).toThrow(CorruptedIndexError);
    });
  });

  describe('corrupted files: structure behind a valid checksum', () => {
    const expectCorrupted = (raw: IRawIndex | Uint8Array, message: string | RegExp): unknown => {
      const bytes = raw instanceof Uint8Array ? raw : rawIndexBytes(raw);
      const error = catchError(() => deserializeSegmentedIndex(bytes));

      expect(error).toBeInstanceOf(CorruptedIndexError);
      expect(error).toMatchObject({
        message: typeof message === 'string' ? expect.stringContaining(message) : expect.stringMatching(message),
      });
      return error;
    };

    test('should reject data after the last term', () => {
      expectCorrupted(
        withEnvelope([...varint(0, 0), 0x00]),
        /^Corrupted index data: unexpected trailing data at offset 7$/,
      );
    });

    test('should reject a body that ends before the document count', () => {
      expectCorrupted(withEnvelope([]), 'Truncated varint at offset 5');
    });

    test('should reject a body that ends before the term count', () => {
      expectCorrupted(withEnvelope([...varint(0)]), 'Truncated varint at offset 6');
    });

    test('should reject a document count larger than the remaining data without allocating it', () => {
      expectCorrupted(
        withEnvelope([...varint(Number.MAX_SAFE_INTEGER, 0)]),
        /document count 9007199254740991 exceeds the remaining data/,
      );
    });

    test('should reject a term count larger than the remaining data', () => {
      expectCorrupted(withEnvelope([...varint(0, 1000)]), /term count 1000 exceeds the remaining data/);
    });

    test('should reject a count that only slightly exceeds the remaining data', () => {
      expectCorrupted(
        withEnvelope([...varint(0, 3), 0x00, 0x00]),
        'Corrupted index data: term count 3 exceeds the remaining data',
      );
    });

    test('should reject a source length that runs past the end of the data', () => {
      expectCorrupted(
        withEnvelope([...varint(1, 100), 0x61, ...varint(0, 0)]),
        /Unexpected end of data at offset 7/,
      );
    });

    test('should reject a source length that runs a few bytes past the end of the data', () => {
      expectCorrupted(
        withEnvelope([...varint(1, 5), 0x61, 0x62, 0x63]),
        'Corrupted index data: Unexpected end of data at offset 7',
      );
    });

    test('should read a string that ends exactly at the end of the data, then fail on the missing fields', () => {
      expectCorrupted(
        withEnvelope([...varint(1, 2), 0x61, 0x62]),
        'Corrupted index data: Truncated varint at offset 9',
      );
    });

    test('should reject a source that is not valid UTF-8 and keep the decoder error as the cause', () => {
      const error = expectCorrupted(
        withEnvelope([...varint(1, 2), 0xc3, 0x28, ...varint(0, 0)]),
        /Invalid UTF-8 string at offset 7/,
      );

      expect(error).toMatchObject({ cause: expect.any(MalformedDataError) });
      expect(error).toHaveProperty('cause.cause', expect.any(TypeError));
    });

    test('should reject a non-canonical varint inside the body', () => {
      expectCorrupted(withEnvelope([0x80, 0x00, ...varint(0)]), 'Non-canonical varint at offset 5');
    });

    test('should reject duplicate sources and keep DuplicateSourceError as the cause', () => {
      const error = expectCorrupted(
        { documents: [{ source: 'a', length: 0 }, { source: 'a', length: 0 }], terms: [] },
        'Document source "a" is already indexed',
      );

      expect(error).toMatchObject({ cause: expect.any(DuplicateSourceError) });
    });

    test.each([
      { name: 'out of order', first: 'dog', second: 'cat' },
      { name: 'duplicated', first: 'cat', second: 'cat' },
    ])('should reject terms that are $name', ({ first, second }) => {
      expectCorrupted(
        {
          documents: [{ source: 'a', length: 2 }],
          terms: [
            { term: first, docIdGaps: [0], postings: [{ positionGaps: [1] }] },
            { term: second, docIdGaps: [0], postings: [{ positionGaps: [2] }] },
          ],
        },
        `term "${second}" is out of order or duplicated`,
      );
    });

    test('should reject a term with an empty posting list', () => {
      expectCorrupted(
        { documents: [{ source: 'a', length: 0 }], terms: [{ term: 'cat', docIdGaps: [], postings: [] }] },
        'term "cat" has an empty posting list',
      );
    });

    test('should reject a document frequency larger than the remaining data', () => {
      expectCorrupted(
        withEnvelope([...varint(0, 1), ...utf8('cat'), ...varint(500)]),
        /document frequency 500 exceeds the remaining data/,
      );
    });

    test('should reject duplicate document ids in a posting list', () => {
      const error = expectCorrupted(
        {
          documents: [{ source: 'a', length: 2 }],
          terms: [{ term: 'cat', docIdGaps: [0, 0], postings: [{ positionGaps: [1] }, { positionGaps: [2] }] }],
        },
        'invalid document ids for term "cat": Gap at index 1 must be a positive safe integer, got 0',
      );

      expect(error).toMatchObject({ cause: expect.any(RangeError) });
    });

    test('should reject a posting for a document that does not exist', () => {
      expectCorrupted(
        {
          documents: [{ source: 'a', length: 1 }],
          terms: [{ term: 'cat', docIdGaps: [5], postings: [{ positionGaps: [1] }] }],
        },
        'term "cat" refers to unknown document 5',
      );
    });

    test('should reject a posting with zero term frequency', () => {
      expectCorrupted(
        {
          documents: [{ source: 'a', length: 0 }],
          terms: [{ term: 'cat', docIdGaps: [0], postings: [{ tf: 0, positionGaps: [] }] }],
        },
        'term "cat" has zero frequency in document 0',
      );
    });

    test('should reject a term frequency larger than the remaining data', () => {
      expectCorrupted(
        withEnvelope([...varint(1), ...utf8('a'), ...varint(1, 1), ...utf8('cat'), ...varint(1, 0, 300)]),
        /term frequency 300 exceeds the remaining data/,
      );
    });

    test('should reject duplicate positions of one term in a document', () => {
      expectCorrupted(
        {
          documents: [{ source: 'a', length: 2 }],
          terms: [{ term: 'cat', docIdGaps: [0], postings: [{ positionGaps: [3, 0] }] }],
        },
        'invalid positions for term "cat" in document 0: Gap at index 1 must be a positive safe integer, got 0',
      );
    });

    test('should reject position 0 and keep InvalidTokenPositionError as the cause', () => {
      const error = expectCorrupted(
        {
          documents: [{ source: 'a', length: 1 }],
          terms: [{ term: 'cat', docIdGaps: [0], postings: [{ positionGaps: [0] }] }],
        },
        /Invalid token position 0/,
      );

      expect(error).toMatchObject({ cause: expect.any(InvalidTokenPositionError) });
    });

    test('should reject two terms that occupy the same position in one document', () => {
      const error = expectCorrupted(
        {
          documents: [{ source: 'a', length: 2 }],
          terms: [
            { term: 'cat', docIdGaps: [0], postings: [{ positionGaps: [4] }] },
            { term: 'dog', docIdGaps: [0], postings: [{ positionGaps: [4] }] },
          ],
        },
        /Invalid token position 4/,
      );

      expect(error).toMatchObject({ cause: expect.any(InvalidTokenPositionError) });
    });

    test.each([
      { name: 'larger', length: 3, actual: 2 },
      { name: 'smaller', length: 1, actual: 2 },
    ])('should reject a stored document length $name than its indexed tokens', ({ length, actual }) => {
      expectCorrupted(
        { ...VALID_RAW_INDEX, documents: [{ source: 'a.txt', length }] },
        `document 0 declares length ${length} but has ${actual} indexed tokens`,
      );
    });

    test('should reject a term count that promises more terms than are written', () => {
      expectCorrupted({ ...VALID_RAW_INDEX, termCount: 3 }, /Truncated varint|Unexpected end of data/);
    });

    test('should reject a document count that promises more documents than are written', () => {
      expectCorrupted({ ...VALID_RAW_INDEX, documentCount: 2 }, /Corrupted index data: /);
    });

    test.each([
      { name: 'all zero bytes', bytes: new Uint8Array(64) },
      { name: 'all 0xff bytes', bytes: new Uint8Array(64).fill(0xff) },
      { name: 'magic only', bytes: Uint8Array.from([...MAGIC, 1, 0, 0, 0, 0]) },
    ])('should reject $name with CorruptedIndexError and nothing else', ({ bytes }) => {
      expect(catchError(() => deserializeSegmentedIndex(bytes))).toBeInstanceOf(CorruptedIndexError);
    });
  });
});
