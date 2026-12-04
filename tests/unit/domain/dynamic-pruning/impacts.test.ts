import { describe, expect, test } from 'vitest';

import { toDocId } from '../../../../src/data/inverted-index/public-api.js';
import {
  buildTermImpacts,
  maxImpactScore,
  selectCompetitiveImpacts,
  type IImpact,
  type IImpactPosting,
} from '../../../../src/domain/dynamic-pruning/public-api.js';

const impact = (termFrequency: number, documentLength: number): IImpact => ({
  termFrequency,
  documentLength,
});

const posting = (docId: number, termFrequency: number, documentLength: number): IImpactPosting => ({
  docId: toDocId(docId),
  termFrequency,
  documentLength,
});

const bm25 =
  (idf: number, k1: number, b: number, avgDocLength: number) =>
  (termFrequency: number, documentLength: number): number => {
    const lengthNorm = 1 - b + b * (documentLength / avgDocLength);
    return idf * ((termFrequency * (k1 + 1)) / (termFrequency + k1 * lengthNorm));
  };

describe('Domain Dynamic Pruning impacts', () => {
  describe(selectCompetitiveImpacts.name, () => {
    test('should return an empty list for no impacts', () => {
      expect(selectCompetitiveImpacts([])).toStrictEqual([]);
    });

    test('should keep a single impact', () => {
      expect(selectCompetitiveImpacts([impact(2, 7)])).toStrictEqual([impact(2, 7)]);
    });

    test('should keep only the pair that dominates all others', () => {
      const impacts = [impact(1, 5), impact(2, 4), impact(3, 3)];

      expect(selectCompetitiveImpacts(impacts)).toStrictEqual([impact(3, 3)]);
    });

    test('should keep every pair when none is dominated, ordered by frequency descending', () => {
      const impacts = [impact(1, 2), impact(3, 6), impact(2, 4)];

      expect(selectCompetitiveImpacts(impacts)).toStrictEqual([
        impact(3, 6),
        impact(2, 4),
        impact(1, 2),
      ]);
    });

    test('should keep the shortest document among pairs with equal frequency', () => {
      const impacts = [impact(2, 5), impact(2, 3), impact(2, 4)];

      expect(selectCompetitiveImpacts(impacts)).toStrictEqual([impact(2, 3)]);
    });

    test('should keep the highest frequency among pairs with equal length', () => {
      const impacts = [impact(1, 4), impact(3, 4), impact(2, 4)];

      expect(selectCompetitiveImpacts(impacts)).toStrictEqual([impact(3, 4)]);
    });

    test('should keep one copy of repeated pairs', () => {
      expect(selectCompetitiveImpacts([impact(2, 3), impact(2, 3)])).toStrictEqual([impact(2, 3)]);
    });

    test('should drop pairs dominated by a pair with higher frequency and shorter length', () => {
      const impacts = [
        impact(1, 1),
        impact(4, 10),
        impact(2, 5),
        impact(3, 5),
        impact(2, 2),
        impact(1, 3),
      ];

      expect(selectCompetitiveImpacts(impacts)).toStrictEqual([
        impact(4, 10),
        impact(3, 5),
        impact(2, 2),
        impact(1, 1),
      ]);
    });

    test('should not mutate the input', () => {
      const impacts = Object.freeze([impact(1, 2), impact(3, 1)]);

      selectCompetitiveImpacts(impacts);

      expect(impacts).toStrictEqual([impact(1, 2), impact(3, 1)]);
    });
  });

  describe(buildTermImpacts.name, () => {
    const postings = [
      posting(1, 2, 4),
      posting(3, 1, 2),
      posting(4, 3, 9),
      posting(8, 1, 1),
      posting(9, 2, 6),
    ];

    test('should keep DocIds and term frequencies in posting order', () => {
      const impacts = buildTermImpacts(postings, 2);

      expect(impacts.docIds).toStrictEqual([1, 3, 4, 8, 9]);
      expect(impacts.termFrequencies).toStrictEqual([2, 1, 3, 1, 2]);
      expect(impacts.blockSize).toBe(2);
    });

    test('should put every posting into its own block for blockSize 1', () => {
      const impacts = buildTermImpacts(postings, 1);

      expect(impacts.blocks).toStrictEqual([
        { lastDocId: 1, impacts: [impact(2, 4)] },
        { lastDocId: 3, impacts: [impact(1, 2)] },
        { lastDocId: 4, impacts: [impact(3, 9)] },
        { lastDocId: 8, impacts: [impact(1, 1)] },
        { lastDocId: 9, impacts: [impact(2, 6)] },
      ]);
    });

    test('should make a shorter last block when the size is not a multiple of blockSize', () => {
      const impacts = buildTermImpacts(postings, 2);

      expect(impacts.blocks).toStrictEqual([
        { lastDocId: 3, impacts: [impact(2, 4), impact(1, 2)] },
        { lastDocId: 8, impacts: [impact(3, 9), impact(1, 1)] },
        { lastDocId: 9, impacts: [impact(2, 6)] },
      ]);
    });

    test('should make equal blocks when the size is an exact multiple of blockSize', () => {
      const impacts = buildTermImpacts(postings.slice(0, 4), 2);

      expect(impacts.blocks.map((block) => block.lastDocId)).toStrictEqual([3, 8]);
    });

    test('should make one block when blockSize is larger than the number of postings', () => {
      const impacts = buildTermImpacts(postings, 128);

      expect(impacts.blocks).toStrictEqual([
        { lastDocId: 9, impacts: [impact(3, 9), impact(2, 4), impact(1, 1)] },
      ]);
    });

    test('should make one block when blockSize equals the number of postings', () => {
      expect(buildTermImpacts(postings, 5).blocks).toHaveLength(1);
    });

    test('should keep the competitive pairs of all blocks as the term-level pairs', () => {
      const impacts = buildTermImpacts(postings, 1);

      expect(impacts.impacts).toStrictEqual([impact(3, 9), impact(2, 4), impact(1, 1)]);
    });

    test('should build no blocks and no pairs for an empty posting list', () => {
      expect(buildTermImpacts([], 4)).toStrictEqual({
        docIds: [],
        termFrequencies: [],
        blockSize: 4,
        blocks: [],
        impacts: [],
      });
    });
  });

  describe(maxImpactScore.name, () => {
    test('should return 0 for no impacts', () => {
      expect(maxImpactScore([], () => 5)).toBe(0);
    });

    test('should return the largest score over all pairs, wherever it is in the list', () => {
      const scoreOf = (termFrequency: number, documentLength: number): number =>
        termFrequency / documentLength;

      expect(maxImpactScore([impact(1, 2), impact(3, 2), impact(2, 4)], scoreOf)).toBe(1.5);
      expect(maxImpactScore([impact(3, 2), impact(1, 2), impact(2, 4)], scoreOf)).toBe(1.5);
      expect(maxImpactScore([impact(1, 2), impact(2, 4), impact(3, 2)], scoreOf)).toBe(1.5);
    });

    test('should match the hand-computed BM25 bound of a pair list', () => {
      // idf = ln 2, k1 = 1.2, b = 0.75, avgdl = 4
      // (3, 6): norm = 0.25 + 0.75 * 1.5 = 1.375 -> ln2 * 6.6 / (3 + 1.65) = 0.983822
      // (1, 2): norm = 0.25 + 0.75 * 0.5 = 0.625 -> ln2 * 2.2 / (1 + 0.75) = 0.871385
      const bound = maxImpactScore([impact(3, 6), impact(1, 2)], bm25(Math.LN2, 1.2, 0.75, 4));

      expect(bound).toBeCloseTo(0.983822, 6);
    });

    test('should pick the short document when the length penalty outweighs the frequency', () => {
      // idf = 1, k1 = 1.2, b = 1, avgdl = 2
      // (2, 20): norm = 10 -> 4.4 / (2 + 12) = 0.314286; (1, 1): norm = 0.5 -> 2.2 / 1.6 = 1.375
      const bound = maxImpactScore([impact(2, 20), impact(1, 1)], bm25(1, 1.2, 1, 2));

      expect(bound).toBeCloseTo(1.375, 10);
    });
  });
});
