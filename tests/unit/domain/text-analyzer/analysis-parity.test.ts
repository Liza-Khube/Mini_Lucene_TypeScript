import { describe, expect, test } from 'vitest';
import { SearchEngine } from '../../../../src/application/search-engine/public-api.js';
import { analyzeQuery } from '../../../../src/domain/query-analyzer/public-api.js';
import { parseQuery } from '../../../../src/domain/query-parser/public-api.js';
import {
  TextAnalyzer,
  isStopWord,
  tokenize,
} from '../../../../src/domain/text-analyzer/public-api.js';

interface IParityCase {
  readonly input: string;
  readonly expectedRawTokens: readonly string[];
  readonly expectedKind: 'empty' | 'stop-words-only' | 'term' | 'phrase';
}

const PARITY_CASES: readonly IParityCase[] = [
  // ASCII character-class boundaries (` < a..z < {, @ < A..Z < [, / < 0..9 < :)
  { input: '`', expectedRawTokens: [], expectedKind: 'empty' },
  { input: 'a', expectedRawTokens: ['a'], expectedKind: 'stop-words-only' },
  { input: 'z', expectedRawTokens: ['z'], expectedKind: 'term' },
  { input: '{', expectedRawTokens: [], expectedKind: 'empty' },
  { input: '@', expectedRawTokens: [], expectedKind: 'empty' },
  { input: 'A', expectedRawTokens: ['a'], expectedKind: 'stop-words-only' },
  { input: 'Z', expectedRawTokens: ['z'], expectedKind: 'term' },
  { input: '[', expectedRawTokens: [], expectedKind: 'empty' },
  { input: '/', expectedRawTokens: [], expectedKind: 'empty' },
  { input: '0', expectedRawTokens: ['0'], expectedKind: 'term' },
  { input: '9', expectedRawTokens: ['9'], expectedKind: 'term' },
  { input: ':', expectedRawTokens: [], expectedKind: 'empty' },
  // Unicode lowercase folding & punctuation-joined words
  { input: '\u212Aelvin', expectedRawTokens: ['kelvin'], expectedKind: 'term' },
  { input: '\u0130stanbul', expectedRawTokens: ['i', 'stanbul'], expectedKind: 'phrase' },
  { input: 'e-mail', expectedRawTokens: ['e', 'mail'], expectedKind: 'phrase' },
  { input: 'rock-OR-roll', expectedRawTokens: ['rock', 'or', 'roll'], expectedKind: 'phrase' },
  { input: 'café', expectedRawTokens: ['caf'], expectedKind: 'term' },
  { input: 'naïve', expectedRawTokens: ['na', 've'], expectedKind: 'phrase' },
  // Non-ASCII separators, control chars, punctuation-only
  { input: 'кіт', expectedRawTokens: [], expectedKind: 'empty' },
  { input: '🐱', expectedRawTokens: [], expectedKind: 'empty' },
  { input: '---', expectedRawTokens: [], expectedKind: 'empty' },
  { input: '\0', expectedRawTokens: [], expectedKind: 'empty' },
  // Object.prototype property names
  { input: 'constructor', expectedRawTokens: ['constructor'], expectedKind: 'term' },
  { input: '__proto__', expectedRawTokens: ['proto'], expectedKind: 'term' },
  { input: 'toString', expectedRawTokens: ['tostring'], expectedKind: 'term' },
];

describe('Cross-caller analysis rule parity', () => {
  const textAnalyzer = new TextAnalyzer();

  test.each(PARITY_CASES)(
    'should analyze $input consistently across TextAnalyzer, QueryAnalyzer, and SearchEngine ($expectedKind)',
    ({ input, expectedRawTokens, expectedKind }) => {
      const rawTokens = tokenize(input);
      expect(rawTokens.map((t) => t.term)).toStrictEqual(expectedRawTokens);

      const docTokens = textAnalyzer.analyze(input);
      const parsed = parseQuery(input);

      if (expectedKind === 'empty') {
        expect(docTokens).toStrictEqual([]);
        expect(parsed).toStrictEqual({ kind: 'empty' });
      } else {
        expect(parsed.kind).toBe('query');
        if (parsed.kind !== 'query') {
          throw new Error('Expected non-empty parsed query');
        }
        const analyzed = analyzeQuery(parsed.ast);

        if (expectedKind === 'stop-words-only') {
          expect(docTokens).toStrictEqual([]);
          expect(analyzed).toStrictEqual({ kind: 'stop-words-only' });
        } else if (expectedKind === 'term') {
          expect(docTokens).toHaveLength(1);
          expect(analyzed).toStrictEqual({
            kind: 'query',
            node: {
              type: 'term',
              value: docTokens[0]!.term,
              surface: expectedRawTokens[0]!,
            },
          });
        } else {
          const nonStopRaw = rawTokens.filter((t) => !isStopWord(t.term));
          expect(docTokens).toHaveLength(nonStopRaw.length);
          expect(analyzed).toStrictEqual({
            kind: 'query',
            node: {
              type: 'phrase',
              terms: docTokens.map((t, idx) => ({
                value: t.term,
                offset: t.position - 1,
                surface: nonStopRaw[idx]!.term,
              })),
            },
          });
        }
      }

      const engine = new SearchEngine({ clock: () => 0 });
      engine.indexDocuments([{ source: 'doc.txt', rawText: input }]);
      const searchResult = engine.search(input);

      if (expectedKind === 'empty') {
        expect(searchResult.status).toBe('empty-query');
      } else if (expectedKind === 'stop-words-only') {
        expect(searchResult.status).toBe('stop-words-only');
      } else {
        expect(searchResult.status).toBe('ok');
        expect(searchResult.hits.map((h) => h.source)).toStrictEqual(['doc.txt']);
      }
    },
  );
});
