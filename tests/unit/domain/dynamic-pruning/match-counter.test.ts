import { describe, expect, test } from 'vitest';

import { countMatchingDocuments } from '../../../../src/domain/dynamic-pruning/public-api.js';

describe('Domain Dynamic Pruning match counter', () => {
  describe(countMatchingDocuments.name, () => {
    test('should count 0 documents for no posting lists', () => {
      expect(countMatchingDocuments([], 10)).toBe(0);
    });

    test('should count the length of a single posting list', () => {
      expect(countMatchingDocuments([[1, 4, 9]], 10)).toBe(3);
    });

    test('should count shared documents of overlapping lists once', () => {
      expect(countMatchingDocuments([[0, 1, 2], [1, 2, 3]], 4)).toBe(4);
    });

    test('should add up disjoint lists', () => {
      expect(countMatchingDocuments([[0, 2, 4], [1, 3], [5]], 6)).toBe(6);
    });

    test('should count identical lists once', () => {
      expect(countMatchingDocuments([[3, 7], [3, 7], [3, 7]], 8)).toBe(2);
    });

    test('should count each DocId on the borders of 32-bit words once', () => {
      const lists = [
        [0, 31, 32],
        [31, 63, 64],
        [0, 64, 99],
        [32, 63, 99],
      ];

      expect(countMatchingDocuments(lists, 100)).toBe(6);
    });

    test.each([
      { docId: 0, documentCount: 1 },
      { docId: 31, documentCount: 32 },
      { docId: 32, documentCount: 33 },
      { docId: 63, documentCount: 64 },
      { docId: 64, documentCount: 65 },
    ])(
      'should count DocId $docId once when it is the last document of $documentCount',
      ({ docId, documentCount }) => {
        expect(countMatchingDocuments([[docId], [docId]], documentCount)).toBe(1);
      },
    );

    test('should tell apart DocIds that share a bit position in different words', () => {
      expect(countMatchingDocuments([[1, 33, 65], [1, 33, 65, 97]], 98)).toBe(4);
      expect(countMatchingDocuments([[5], [37], [69]], 70)).toBe(3);
    });

    test('should count every document of a large collection once', () => {
      const evens = Array.from({ length: 500 }, (_, i) => i * 2);
      const multiplesOfThree = Array.from({ length: 334 }, (_, i) => i * 3);

      expect(countMatchingDocuments([evens, multiplesOfThree], 1000)).toBe(500 + 334 - 167);
    });

    test('should count 0 documents in an empty index', () => {
      expect(countMatchingDocuments([[], []], 0)).toBe(0);
    });

    test('should count 0 documents for empty lists in a non-empty index', () => {
      expect(countMatchingDocuments([[], []], 5)).toBe(0);
    });
  });
});
