import { describe, expect, test, vi } from 'vitest';

import { toDocId } from '../../../../src/data/inverted-index/public-api.js';
import {
  ImpactIndex,
  type IPruningIndex,
} from '../../../../src/domain/dynamic-pruning/public-api.js';
import { MissingDocumentError } from '../../../../src/domain/ranking/public-api.js';
import { buildIndex } from './fixtures.js';

const DOCS = ['cat cat dog', 'dog pad', 'cat pad pad pad', 'cat', 'bird'];

describe('Domain Dynamic Pruning impact index', () => {
  describe(ImpactIndex.name, () => {
    test('should read term frequencies from postings and lengths from the document table', () => {
      const impactIndex = new ImpactIndex(buildIndex(DOCS), 2);

      expect(impactIndex.getTermImpacts('cat')).toStrictEqual({
        docIds: [0, 2, 3],
        termFrequencies: [2, 1, 1],
        blockSize: 2,
        blocks: [
          { lastDocId: 2, impacts: [{ termFrequency: 2, documentLength: 3 }] },
          { lastDocId: 3, impacts: [{ termFrequency: 1, documentLength: 1 }] },
        ],
        impacts: [
          { termFrequency: 2, documentLength: 3 },
          { termFrequency: 1, documentLength: 1 },
        ],
      });
    });

    test('should return empty impacts for a term missing from the index', () => {
      const impactIndex = new ImpactIndex(buildIndex(DOCS), 2);

      expect(impactIndex.getTermImpacts('missing')).toStrictEqual({
        docIds: [],
        termFrequencies: [],
        blockSize: 2,
        blocks: [],
        impacts: [],
      });
    });

    test('should build the impacts of a term once and reuse them', () => {
      const index = buildIndex(DOCS);
      const getPostings = vi.spyOn(index, 'getPostings');
      const impactIndex = new ImpactIndex(index, 2);

      const first = impactIndex.getTermImpacts('cat');
      const second = impactIndex.getTermImpacts('cat');
      impactIndex.getTermImpacts('dog');

      expect(second).toBe(first);
      expect(getPostings).toHaveBeenCalledTimes(2);
      expect(getPostings).toHaveBeenNthCalledWith(1, 'cat');
      expect(getPostings).toHaveBeenNthCalledWith(2, 'dog');
    });

    test('should keep separate caches for separate impact indexes', () => {
      const index = buildIndex(DOCS);

      const small = new ImpactIndex(index, 1).getTermImpacts('cat');
      const large = new ImpactIndex(index, 128).getTermImpacts('cat');

      expect(small.blocks).toHaveLength(3);
      expect(large.blocks).toHaveLength(1);
    });

    test('should throw MissingDocumentError when a posting points to an unknown document', () => {
      const index: IPruningIndex = {
        documentCount: 1,
        averageDocumentLength: 1,
        getDocument: () => undefined,
        getDocumentFrequency: () => 1,
        getPostings: () => buildIndex(['cat']).getPostings('cat'),
      };

      let caught: unknown;
      try {
        new ImpactIndex(index, 2).getTermImpacts('cat');
      } catch (error: unknown) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(MissingDocumentError);
      expect(caught).toMatchObject({
        message: `Document with DocId ${toDocId(0)} was not found in the index`,
      });
    });
  });
});
