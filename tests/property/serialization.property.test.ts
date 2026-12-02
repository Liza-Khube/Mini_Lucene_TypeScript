import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  SearchEngine,
  type SearchResult,
} from '../../src/application/search-engine/public-api.js';
import {
  InvertedIndex,
  assertIndexConsistent,
  toDocId,
  type IToken,
} from '../../src/data/inverted-index/public-api.js';
import {
  CorruptedIndexError,
  MAX_VARINT_BYTES,
  MalformedDataError,
  decodeSortedIntegers,
  decodeVarint,
  deltaDecode,
  deltaEncode,
  deserializeIndex,
  encodeSortedIntegers,
  encodeVarint,
  serializeIndex,
} from '../../src/infrastructure/serialization/public-api.js';
import {
  FC_ENGINE_PARAMS,
  FC_PARAMS,
  STEM_FAMILY_WORDS,
  lowercaseTokenArb,
  querySafeWordArb,
} from './arbitraries.js';

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

const BOUNDARY_VALUES: readonly number[] = [
  0,
  1,
  127,
  128,
  255,
  256,
  16_383,
  16_384,
  2 ** 21 - 1,
  2 ** 21,
  2 ** 28 - 1,
  2 ** 28,
  2 ** 31 - 1,
  2 ** 31,
  2 ** 32 - 1,
  2 ** 32,
  2 ** 35,
  2 ** 49,
  MAX_SAFE,
];

const varintValueArb: fc.Arbitrary<number> = fc.oneof(
  { weight: 2, arbitrary: fc.constantFrom(...BOUNDARY_VALUES) },
  {
    weight: 2,
    arbitrary: fc
      .tuple(fc.constantFrom(...BOUNDARY_VALUES), fc.integer({ min: -2, max: 2 }))
      .map(([boundary, delta]) => Math.min(MAX_SAFE, Math.max(0, boundary + delta))),
  },
  { weight: 2, arbitrary: fc.nat() },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: 2 ** 32 - 1 }) },
  { weight: 1, arbitrary: fc.maxSafeNat() },
);

const ascendingArb: fc.Arbitrary<number[]> = fc
  .oneof(
    fc.uniqueArray(fc.nat({ max: 1000 }), { maxLength: 60 }),
    fc.uniqueArray(fc.integer({ min: 0, max: 2 ** 32 }), { maxLength: 60 }),
    fc.uniqueArray(fc.maxSafeNat(), { maxLength: 30 }),
  )
  .map((values) => [...values].sort((a, b) => a - b));

const expectedVarintLength = (value: number): number => {
  let length = 1;
  let rest = Math.floor(value / 128);
  while (rest > 0) {
    length += 1;
    rest = Math.floor(rest / 128);
  }
  return length;
};

const docTokensArb: fc.Arbitrary<IToken[]> = fc
  .array(
    fc.record({
      term: fc.oneof(
        { weight: 4, arbitrary: fc.constantFrom(...STEM_FAMILY_WORDS) },
        { weight: 1, arbitrary: lowercaseTokenArb },
      ),
      gap: fc.oneof(
        { weight: 5, arbitrary: fc.integer({ min: 1, max: 4 }) },
        { weight: 1, arbitrary: fc.integer({ min: 100, max: 100_000 }) },
      ),
    }),
    { minLength: 0, maxLength: 25 },
  )
  .map((items) => {
    const result: IToken[] = [];
    let position = 0;
    for (const { term, gap } of items) {
      position += gap;
      result.push({ term, position });
    }
    return result;
  });

const sourceArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.string({ unit: 'grapheme', maxLength: 6 }),
);

const indexArb: fc.Arbitrary<InvertedIndex> = fc
  .uniqueArray(fc.tuple(sourceArb, docTokensArb), {
    maxLength: 15,
    selector: ([source]) => source,
  })
  .map((docs) => {
    const index = new InvertedIndex();
    for (const [source, tokens] of docs) {
      index.addDocument(source, tokens);
    }
    return index;
  });

const snapshotOf = (index: InvertedIndex) => {
  const terms = [...index.terms()];
  return {
    documentCount: index.documentCount,
    termCount: index.termCount,
    averageDocumentLength: index.averageDocumentLength,
    documents: Array.from({ length: index.documentCount }, (_, d) => index.getDocument(toDocId(d))),
    terms,
    postings: terms.map((term) => index.getPostings(term).toArray()),
  };
};

const corpusArb: fc.Arbitrary<Array<{ source: string; rawText: string }>> = fc
  .array(
    fc.oneof(
      fc.constant(''),
      fc.constant('the and of'),
      fc.array(querySafeWordArb, { minLength: 1, maxLength: 12 }).map((words) => words.join(' ')),
    ),
    { minLength: 1, maxLength: 12 },
  )
  .map((texts) =>
    texts.map((rawText, idx) => ({ source: `doc-${String(idx).padStart(2, '0')}.txt`, rawText })),
  );

const queryArb: fc.Arbitrary<string> = fc.oneof(
  querySafeWordArb,
  fc.tuple(querySafeWordArb, querySafeWordArb).map(([a, b]) => `${a} OR ${b}`),
  fc.tuple(querySafeWordArb, querySafeWordArb).map(([a, b]) => `${a} AND NOT ${b}`),
  fc.tuple(querySafeWordArb, querySafeWordArb).map(([a, b]) => `"${a} ${b}"`),
  fc.tuple(querySafeWordArb, querySafeWordArb).map(([a, b]) => `(${a} ${b}) OR NOT ${a}`),
  fc.constantFrom(...STEM_FAMILY_WORDS).map((word) => `${word}x~`),
);

type QueryOutcome = Omit<SearchResult, 'durationMs'> | { readonly error: string };

const outcomeOf = (engine: SearchEngine, query: string, topK: number): QueryOutcome => {
  try {
    const { durationMs: _durationMs, ...rest } = engine.search(query, { topK });
    return rest;
  } catch (error: unknown) {
    return { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
  }
};

describe('Property Compression & Serialization', () => {
  test('varint round-trips any non-negative safe integer with a minimal, self-terminating encoding', () => {
    fc.assert(
      fc.property(varintValueArb, (value) => {
        const bytes = encodeVarint(value);

        expect(decodeVarint(bytes)).toStrictEqual({ value, nextOffset: bytes.length });
        expect(bytes.length).toBe(expectedVarintLength(value));
        expect(bytes.length).toBeLessThanOrEqual(MAX_VARINT_BYTES);
        expect([...bytes.subarray(0, -1)].every((b) => b >= 0x80)).toBe(true);
        expect(bytes.at(-1)!).toBeLessThan(0x80);
        if (bytes.length > 1) {
          expect(bytes.at(-1)).not.toBe(0);
        }
      }),
      FC_PARAMS,
    );
  });

  test('concatenated varints decode back to the original sequence', () => {
    fc.assert(
      fc.property(fc.array(varintValueArb, { maxLength: 40 }), (values) => {
        const bytes = Uint8Array.from(values.flatMap((v) => [...encodeVarint(v)]));

        const decoded: number[] = [];
        let offset = 0;
        while (offset < bytes.length) {
          const result = decodeVarint(bytes, offset);
          decoded.push(result.value);
          offset = result.nextOffset;
        }

        expect(decoded).toStrictEqual(values);
        expect(offset).toBe(bytes.length);
      }),
      FC_PARAMS,
    );
  });

  test('deltaEncode yields positive gaps whose prefix sums (deltaDecode) restore any strictly ascending array', () => {
    fc.assert(
      fc.property(ascendingArb, (values) => {
        const gaps = deltaEncode(values);

        expect(gaps).toHaveLength(values.length);
        if (values.length > 0) {
          expect(gaps[0]).toBe(values[0]);
        }
        expect(gaps.slice(1).every((gap) => Number.isSafeInteger(gap) && gap >= 1)).toBe(true);
        expect(deltaDecode(gaps)).toStrictEqual(values);
      }),
      FC_PARAMS,
    );
  });

  test('decode(encode(xs)) = xs for delta + varint, and it never takes more bytes than plain varints', () => {
    fc.assert(
      fc.property(ascendingArb, (values) => {
        const encoded = encodeSortedIntegers(values);
        const plainLength = values.reduce((sum, v) => sum + encodeVarint(v).length, 0);

        expect(decodeSortedIntegers(encoded)).toStrictEqual(values);
        expect(encoded.length).toBeLessThanOrEqual(plainLength);
      }),
      FC_PARAMS,
    );
  });

  test('decoding arbitrary bytes returns a value or throws MalformedDataError, never anything else', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 24 }), (bytes) => {
        for (const decode of [() => decodeVarint(bytes), () => decodeSortedIntegers(bytes)]) {
          try {
            decode();
          } catch (error: unknown) {
            expect(error).toBeInstanceOf(MalformedDataError);
          }
        }
      }),
      FC_PARAMS,
    );
  });

  test('deserializeIndex(serializeIndex(index)) restores the same index and re-serializes to identical bytes', () => {
    fc.assert(
      fc.property(indexArb, (index) => {
        const bytes = serializeIndex(index);
        const loaded = deserializeIndex(bytes);

        assertIndexConsistent(loaded);
        expect(snapshotOf(loaded)).toStrictEqual(snapshotOf(index));
        expect(serializeIndex(loaded)).toStrictEqual(bytes);
      }),
      FC_PARAMS,
    );
  });

  test('a corrupted file (byte flip, truncation, extra bytes) fails with CorruptedIndexError only', () => {
    fc.assert(
      fc.property(
        indexArb,
        fc.nat(),
        fc.integer({ min: 1, max: 255 }),
        fc.nat(),
        fc.uint8Array({ minLength: 1, maxLength: 8 }),
        (index, flipSeed, mask, cutSeed, extra) => {
          const bytes = serializeIndex(index);

          const flipped = Uint8Array.from(bytes);
          const flipAt = flipSeed % bytes.length;
          flipped[flipAt] = flipped[flipAt]! ^ mask;

          const truncated = bytes.subarray(0, cutSeed % bytes.length);
          const extended = Uint8Array.from([...bytes, ...extra]);

          for (const corrupted of [flipped, truncated, extended]) {
            expect(() => deserializeIndex(corrupted)).toThrow(CorruptedIndexError);
          }
        },
      ),
      FC_PARAMS,
    );
  });

  test('random bytes, with or without a valid header, fail with CorruptedIndexError only', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.uint8Array({ maxLength: 64 }), (withHeader, tail) => {
        const bytes = withHeader ? Uint8Array.from([0x4d, 0x4c, 0x49, 0x58, 0x01, ...tail]) : tail;

        expect(() => deserializeIndex(bytes)).toThrow(CorruptedIndexError);
      }),
      FC_PARAMS,
    );
  });

  describe('SearchEngine save -> load', () => {
    let dirPath = '';

    beforeAll(async () => {
      dirPath = await mkdtemp(join(tmpdir(), 'mini-lucene-serialization-property-'));
    });

    afterAll(async () => {
      await rm(dirPath, { recursive: true, force: true });
    });

    test('a loaded index gives the same stats, Top-K hits, and BM25 scores on random queries', async () => {
      let run = 0;
      await fc.assert(
        fc.asyncProperty(corpusArb, fc.array(queryArb, { minLength: 1, maxLength: 6 }), async (docs, queries) => {
          const filePath = join(dirPath, `index-${(run += 1)}.bin`);
          const original = new SearchEngine({ clock: () => 0 });
          original.indexDocuments(docs);
          await original.save(filePath);

          const restored = new SearchEngine({ clock: () => 0 });
          await restored.load(filePath);

          expect(restored.stats()).toStrictEqual(original.stats());
          for (const query of queries) {
            for (const topK of [3, docs.length]) {
              expect(outcomeOf(restored, query, topK)).toStrictEqual(outcomeOf(original, query, topK));
            }
          }
        }),
        FC_ENGINE_PARAMS,
      );
    });
  });
});
