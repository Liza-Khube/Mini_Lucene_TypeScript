import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { SearchEngine } from '../../src/application/search-engine/public-api.js';
import {
  TextAnalyzer,
  isStopWord,
  stem,
  tokenize,
} from '../../src/domain/text-analyzer/public-api.js';
import {
  FC_ENGINE_PARAMS,
  FC_PARAMS,
  STOP_WORDS_SAMPLE,
  STEM_FAMILY_WORDS,
  TRICKY_LOWERCASE_CHARS,
  lowercaseTokenArb,
  querySafeWordArb,
} from './arbitraries.js';

const analyzer = new TextAnalyzer();

const mixedTextArb: fc.Arbitrary<string> = fc
  .array(
    fc.oneof(
      fc.constantFrom(...STEM_FAMILY_WORDS),
      fc.constantFrom(...STOP_WORDS_SAMPLE),
      fc.constantFrom(...TRICKY_LOWERCASE_CHARS),
      fc.constantFrom('CAT', 'Running', 'THE', 'a9', 'Z0', '---', '...', '🐱', 'кіт'),
      fc.constantFrom(' ', '  ', '\t', '\n', '-', ',', '.'),
    ),
    { minLength: 0, maxLength: 35 },
  )
  .map((parts) => parts.join(''));

const porterCandidateWordArb: fc.Arbitrary<string> = fc.oneof(
  lowercaseTokenArb,
  fc
    .tuple(
      fc.constantFrom('cat', 'oper', 'real', 'nation', 'talk', 'digit', 'hope', 'replac'),
      fc.constantFrom(
        's',
        'es',
        'ed',
        'ing',
        'ational',
        'ization',
        'alism',
        'iveness',
        'izer',
        'fulness',
        'ement',
        'ment',
      ),
    )
    .map(([base, suffix]) => `${base}${suffix}`),
);

describe('Property TextAnalyzer', () => {
  test('tokenize and analyze preserve [a-z0-9]+ format, 1-based positions, and stop-word gaps', () => {
    fc.assert(
      fc.property(mixedTextArb, (text) => {
        const rawTokens = tokenize(text);
        const analyzedTokens = analyzer.analyze(text);

        rawTokens.forEach((token, idx) => {
          expect(token.term).toMatch(/^[a-z0-9]+$/);
          expect(token.position).toBe(idx + 1);
        });

        const expectedAnalyzed = rawTokens
          .filter((t) => !isStopWord(t.term))
          .map((t) => ({ term: stem(t.term), position: t.position }));

        expect(analyzedTokens).toStrictEqual(expectedAnalyzed);
        for (let i = 1; i < analyzedTokens.length; i += 1) {
          expect(analyzedTokens[i]!.position).toBeGreaterThan(analyzedTokens[i - 1]!.position);
        }
      }),
      FC_PARAMS,
    );
  });

  test('tokenization and case normalization are idempotent on re-joined tokens', () => {
    fc.assert(
      fc.property(mixedTextArb, (text) => {
        const first = tokenize(text);
        const rejoined = first.map((t) => t.term).join(' ');
        const second = tokenize(rejoined);

        expect(second).toStrictEqual(first);
      }),
      FC_PARAMS,
    );
  });

  test('stemmer is deterministic, never lengthens words, and returns non-empty for non-empty input', () => {
    fc.assert(
      fc.property(porterCandidateWordArb, (word) => {
        const stemmed = stem(word);

        expect(stem(word)).toBe(stemmed);
        expect(stemmed.length).toBeLessThanOrEqual(word.length);
        expect(stemmed.length).toBeGreaterThanOrEqual(1);
      }),
      FC_PARAMS,
    );
  });

  test('tokenize and analyze never throw on arbitrary Unicode code points and return valid tokens', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 250 }), (arbitraryUnicode) => {
        const rawTokens = tokenize(arbitraryUnicode);
        const analyzed = analyzer.analyze(arbitraryUnicode);

        for (const token of rawTokens) {
          expect(token.term).toMatch(/^[a-z0-9]+$/);
          expect(Number.isInteger(token.position)).toBe(true);
          expect(token.position).toBeGreaterThanOrEqual(1);
        }
        expect(analyzed.length).toBeLessThanOrEqual(rawTokens.length);
      }),
      FC_PARAMS,
    );
  });

  test('a query word and its quoted phrase agree across ASCII and Unicode lowercase-folding inputs', () => {
    const docLineArb = fc
      .array(querySafeWordArb, { minLength: 0, maxLength: 8 })
      .map((words) => words.join(' '));

    fc.assert(
      fc.property(
        querySafeWordArb,
        fc.array(docLineArb, { minLength: 1, maxLength: 8 }),
        (word, extraDocs) => {
          const tokens = tokenize(word);
          const docs = [
            { source: 'target.txt', rawText: `alpha ${word} beta` },
            { source: 'reversed.txt', rawText: tokens.map((t) => t.term).reverse().join(' ') },
            ...extraDocs.map((rawText, idx) => ({ source: `extra-${idx}.txt`, rawText })),
          ];

          const engine = new SearchEngine({ clock: () => 0 });
          engine.indexDocuments(docs);

          const wordResult = engine.search(word);
          if (tokens.length === 0) {
            expect(wordResult.status).toBe('empty-query');
            return;
          }

          const phraseResult = engine.search(`"${word}"`);
          expect(wordResult.status).toBe(phraseResult.status);
          expect(wordResult.totalHits).toBe(phraseResult.totalHits);
          expect(wordResult.hits).toStrictEqual(phraseResult.hits);
        },
      ),
      FC_ENGINE_PARAMS,
    );
  });
});
