import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  InvertedIndex,
  assertIndexConsistent,
  toDocId,
  type IToken,
} from '../../src/data/inverted-index/public-api.js';
import { FC_PARAMS, STEM_FAMILY_WORDS } from './arbitraries.js';

const indexTokenStreamArb: fc.Arbitrary<IToken[]> = fc
  .array(
    fc.record({
      term: fc.constantFrom(...STEM_FAMILY_WORDS.slice(0, 8)),
      gap: fc.integer({ min: 1, max: 4 }),
    }),
    { minLength: 0, maxLength: 20 },
  )
  .map((items) => {
    const tokens: IToken[] = [];
    let pos = 0;
    for (const item of items) {
      pos += item.gap;
      tokens.push({ term: item.term, position: pos });
    }
    return tokens;
  });

describe('Property InvertedIndex', () => {
  test('maintains consistency, exact df/tf/positions, and averageDocumentLength for random collections', () => {
    fc.assert(
      fc.property(fc.array(indexTokenStreamArb, { minLength: 0, maxLength: 20 }), (docTokens) => {
        const index = new InvertedIndex();
        docTokens.forEach((tokens, idx) => {
          const docId = index.addDocument(`doc-${idx}.txt`, tokens);
          expect(docId).toBe(toDocId(idx));
        });

        assertIndexConsistent(index);
        expect(index.documentCount).toBe(docTokens.length);

        const expectedByTerm = new Map<string, Map<number, number[]>>();
        let totalTokens = 0;

        docTokens.forEach((tokens, docIdx) => {
          totalTokens += tokens.length;
          for (const { term, position } of tokens) {
            let byDoc = expectedByTerm.get(term);
            if (byDoc === undefined) {
              byDoc = new Map();
              expectedByTerm.set(term, byDoc);
            }
            const positions = byDoc.get(docIdx) ?? [];
            positions.push(position);
            byDoc.set(docIdx, positions);
          }
        });

        expect(index.termCount).toBe(expectedByTerm.size);
        const expectedAvg = docTokens.length === 0 ? 0 : totalTokens / docTokens.length;
        expect(index.averageDocumentLength).toBeCloseTo(expectedAvg, 12);

        for (const [term, byDoc] of expectedByTerm) {
          expect(index.getDocumentFrequency(term)).toBe(byDoc.size);
          const postings = index.getPostings(term).toArray();
          expect(postings).toHaveLength(byDoc.size);

          let totalTermOccurrences = 0;
          for (const posting of postings) {
            const expectedPositions = byDoc.get(posting.docId);
            expect(expectedPositions).toBeDefined();
            expect(posting.positions).toStrictEqual(expectedPositions);
            expect(index.getTermFrequency(term, posting.docId)).toBe(expectedPositions!.length);
            totalTermOccurrences += expectedPositions!.length;
          }

          const inputCount = [...byDoc.values()].reduce((sum, list) => sum + list.length, 0);
          expect(totalTermOccurrences).toBe(inputCount);
        }

        expect(index.getDocumentFrequency('unseen_term')).toBe(0);
        expect(index.getPostings('unseen_term').toArray()).toStrictEqual([]);
      }),
      FC_PARAMS,
    );
  });
});
