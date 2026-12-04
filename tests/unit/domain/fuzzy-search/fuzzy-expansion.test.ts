import { describe, expect, test } from 'vitest';
import {
  expandFuzzyTerms,
  type IFuzzyExpansionIndex,
} from '../../../../src/domain/fuzzy-search/public-api.js';
import type {
  AnalyzedQueryNode,
  IPhraseTerm,
} from '../../../../src/domain/query-analyzer/public-api.js';

interface ICountingIndex {
  readonly index: IFuzzyExpansionIndex;
  readonly scans: () => number;
}

const countingIndex = (...terms: string[]): ICountingIndex => {
  let scans = 0;
  return {
    index: {
      terms: () => {
        scans += 1;
        return terms;
      },
      getDocumentFrequency: (term: string) => (terms.includes(term) ? 1 : 0),
    },
    scans: () => scans,
  };
};

const indexOf = (...terms: string[]): IFuzzyExpansionIndex => countingIndex(...terms).index;

const term = (value: string, surface = value): AnalyzedQueryNode => ({
  type: 'term',
  value,
  surface,
});

const fuzzy = (value: string, surface = value): AnalyzedQueryNode => ({
  type: 'fuzzy',
  value,
  surface,
});

const phraseTerms: readonly IPhraseTerm[] = [
  { value: 'brown', offset: 0, surface: 'brown' },
  { value: 'pillow', offset: 2, surface: 'pillows' },
];

const and = (left: AnalyzedQueryNode, right: AnalyzedQueryNode): AnalyzedQueryNode => ({
  type: 'and',
  left,
  right,
});

const or = (left: AnalyzedQueryNode, right: AnalyzedQueryNode): AnalyzedQueryNode => ({
  type: 'or',
  left,
  right,
});

const not = (operand: AnalyzedQueryNode): AnalyzedQueryNode => ({ type: 'not', operand });

const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
};

describe('Domain Fuzzy search query expansion', () => {
  describe('nodes without fuzzy terms', () => {
    test('should keep terms, phrases and operators as they are and report no expansions', () => {
      const query = and(
        term('cat', 'cats'),
        or(not(term('dog')), { type: 'phrase', terms: phraseTerms }),
      );

      expect(expandFuzzyTerms(query, indexOf('cat', 'dog'))).toStrictEqual({
        node: query,
        fuzzyExpansions: [],
      });
    });

    test('should not read the dictionary when the query has no fuzzy terms', () => {
      const { index, scans } = countingIndex('cat');

      expandFuzzyTerms(or(term('catt'), term('cat')), index);

      expect(scans()).toBe(0);
    });
  });

  describe('a fuzzy term found in the dictionary', () => {
    test('should become a plain term with its surface and no expansion', () => {
      expect(expandFuzzyTerms(fuzzy('cat', 'cats'), indexOf('cat', 'mat'))).toStrictEqual({
        node: term('cat', 'cats'),
        fuzzyExpansions: [],
      });
    });

    test('should not scan the dictionary for similar terms', () => {
      const { index, scans } = countingIndex('cat', 'mat');

      expandFuzzyTerms(fuzzy('cat'), index);

      expect(scans()).toBe(0);
    });
  });

  describe('a fuzzy term missing from the dictionary', () => {
    test('should become a left-deep OR of its matches, closest first, then alphabetically', () => {
      const dictionary = indexOf('mat', 'dog', 'cat', 'cart');

      expect(expandFuzzyTerms(fuzzy('catt'), dictionary)).toStrictEqual({
        node: or(or(term('cart'), term('cat')), term('mat')),
        fuzzyExpansions: [{ term: 'catt', matches: ['cart', 'cat', 'mat'] }],
      });
    });

    test('should become a single term when it has exactly one match', () => {
      expect(expandFuzzyTerms(fuzzy('humann'), indexOf('human', 'soup'))).toStrictEqual({
        node: term('human'),
        fuzzyExpansions: [{ term: 'humann', matches: ['human'] }],
      });
    });

    test('should report the expansion under the surface form the user typed, not its stem', () => {
      expect(
        expandFuzzyTerms(fuzzy('catt', 'catts'), indexOf('cat')).fuzzyExpansions,
      ).toStrictEqual([{ term: 'catts', matches: ['cat'] }]);
    });

    test('should stay a term that finds nothing when no term is within distance 2', () => {
      expect(expandFuzzyTerms(fuzzy('zzzzzz', 'zzzzzz'), indexOf('cat', 'dog'))).toStrictEqual({
        node: term('zzzzzz'),
        fuzzyExpansions: [],
      });
    });

    test('should stay a term that finds nothing in an empty dictionary', () => {
      expect(expandFuzzyTerms(fuzzy('cat'), indexOf())).toStrictEqual({
        node: term('cat'),
        fuzzyExpansions: [],
      });
    });
  });

  describe('fuzzy terms inside operators', () => {
    test('should expand a negated fuzzy term under its NOT', () => {
      expect(expandFuzzyTerms(not(fuzzy('catt')), indexOf('cat', 'mat'))).toStrictEqual({
        node: not(or(term('cat'), term('mat'))),
        fuzzyExpansions: [{ term: 'catt', matches: ['cat', 'mat'] }],
      });
    });

    test('should keep the order of AND and OR operands around expanded terms', () => {
      const query = and(fuzzy('dgo'), or(term('soup'), fuzzy('catt')));

      expect(expandFuzzyTerms(query, indexOf('dog', 'cat', 'soup'))).toStrictEqual({
        node: and(term('dog'), or(term('soup'), term('cat'))),
        fuzzyExpansions: [
          { term: 'dgo', matches: ['dog'] },
          { term: 'catt', matches: ['cat'] },
        ],
      });
    });

    test('should list expansions in the left-to-right order of the query', () => {
      const query = or(fuzzy('matt'), and(fuzzy('dgo'), fuzzy('catt')));

      expect(
        expandFuzzyTerms(query, indexOf('cat', 'dog', 'mat')).fuzzyExpansions.map((e) => e.term),
      ).toStrictEqual(['matt', 'dgo', 'catt']);
    });
  });

  describe('repeated fuzzy terms', () => {
    test('should report a repeated fuzzy word once but expand every occurrence', () => {
      const query = or(fuzzy('catt'), not(fuzzy('catt')));

      expect(expandFuzzyTerms(query, indexOf('cat'))).toStrictEqual({
        node: or(term('cat'), not(term('cat'))),
        fuzzyExpansions: [{ term: 'catt', matches: ['cat'] }],
      });
    });

    test('should scan the dictionary once for a repeated fuzzy word', () => {
      const { index, scans } = countingIndex('cat', 'mat');

      expandFuzzyTerms(and(fuzzy('catt'), or(fuzzy('catt'), fuzzy('catt'))), index);

      expect(scans()).toBe(1);
    });

    test('should scan the dictionary once for two surface forms of a stem and report both', () => {
      const { index, scans } = countingIndex('cat');

      const result = expandFuzzyTerms(or(fuzzy('catt', 'catt'), fuzzy('catt', 'catts')), index);

      expect(result.fuzzyExpansions).toStrictEqual([
        { term: 'catt', matches: ['cat'] },
        { term: 'catts', matches: ['cat'] },
      ]);
      expect(scans()).toBe(1);
    });

    test('should scan the dictionary once per distinct missing fuzzy word', () => {
      const { index, scans } = countingIndex('cat', 'dog');

      expandFuzzyTerms(and(fuzzy('catt'), fuzzy('dgo')), index);

      expect(scans()).toBe(2);
    });
  });

  describe('long queries and input isolation', () => {
    test('should expand a left-deep chain of 1000 fuzzy terms without stack overflow', () => {
      const chain = Array.from({ length: 999 }).reduce<AnalyzedQueryNode>(
        (left) => and(left, fuzzy('catt')),
        fuzzy('catt'),
      );

      const result = expandFuzzyTerms(chain, indexOf('cat'));

      expect(result.fuzzyExpansions).toStrictEqual([{ term: 'catt', matches: ['cat'] }]);
      expect(result.node).toStrictEqual(
        Array.from({ length: 999 }).reduce<AnalyzedQueryNode>(
          (left) => and(left, term('cat')),
          term('cat'),
        ),
      );
    });

    test('should not mutate the input tree', () => {
      const query = deepFreeze(and(fuzzy('catt'), not(or(term('dog'), fuzzy('cat')))));

      expect(() => expandFuzzyTerms(query, indexOf('cat', 'dog'))).not.toThrow();
    });
  });
});
