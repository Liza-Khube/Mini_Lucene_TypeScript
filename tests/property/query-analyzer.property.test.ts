import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  analyzeQuery,
  assertValidExecutableQuery,
  type AnalyzedQueryNode,
} from '../../src/domain/query-analyzer/public-api.js';
import type { QueryNode } from '../../src/domain/query-parser/public-api.js';
import { TextAnalyzer, isStopWord } from '../../src/domain/text-analyzer/public-api.js';
import {
  FC_PARAMS,
  STEM_FAMILY_WORDS,
  STOP_WORDS_SAMPLE,
  lowercaseTokenArb,
  stopWordArb,
} from './arbitraries.js';

const anyWordArb = fc.oneof(
  fc.constantFrom(...STEM_FAMILY_WORDS),
  stopWordArb,
  lowercaseTokenArb,
);

function buildAstArb(wordArb: fc.Arbitrary<string>, maxDepth: number): fc.Arbitrary<QueryNode> {
  const leaf: fc.Arbitrary<QueryNode> = fc.oneof(
    wordArb.map((value): QueryNode => ({ type: 'term', value })),
    wordArb.map((value): QueryNode => ({ type: 'fuzzy', value })),
    fc
      .array(wordArb, { minLength: 1, maxLength: 5 })
      .map((terms): QueryNode => ({ type: 'phrase', terms })),
  );
  if (maxDepth <= 0) {
    return leaf;
  }
  const child = buildAstArb(wordArb, maxDepth - 1);
  return fc.oneof(
    { weight: 2, arbitrary: leaf },
    { weight: 1, arbitrary: child.map((operand): QueryNode => ({ type: 'not', operand })) },
    {
      weight: 2,
      arbitrary: fc
        .tuple(child, child)
        .map(([left, right]): QueryNode => ({ type: 'and', left, right })),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(child, child)
        .map(([left, right]): QueryNode => ({ type: 'or', left, right })),
    },
  );
}

const mixedAstArb: fc.Arbitrary<QueryNode> = buildAstArb(anyWordArb, 3);
const stopOnlyAstArb: fc.Arbitrary<QueryNode> = buildAstArb(stopWordArb, 3);

function deepFreezeAst(node: QueryNode): QueryNode {
  switch (node.type) {
    case 'term':
    case 'fuzzy':
      return Object.freeze({ ...node });
    case 'phrase':
      return Object.freeze({ type: 'phrase', terms: Object.freeze([...node.terms]) });
    case 'not':
      return Object.freeze({ type: 'not', operand: deepFreezeAst(node.operand) });
    case 'and':
    case 'or':
      return Object.freeze({
        type: node.type,
        left: deepFreezeAst(node.left),
        right: deepFreezeAst(node.right),
      });
  }
}

function collectTermNodes(root: AnalyzedQueryNode): string[] {
  const surfaces: string[] = [];
  const stack: AnalyzedQueryNode[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur.type === 'term' || cur.type === 'fuzzy') {
      surfaces.push(cur.surface);
    } else if (cur.type === 'phrase') {
      for (const t of cur.terms) surfaces.push(t.surface);
    } else if (cur.type === 'not') {
      stack.push(cur.operand);
    } else {
      stack.push(cur.right, cur.left);
    }
  }
  return surfaces;
}

describe('Property QueryAnalyzer', () => {
  test('produces valid executable ASTs with no stop words and bounded phrase offsets', () => {
    fc.assert(
      fc.property(mixedAstArb, (ast) => {
        const result = analyzeQuery(ast);
        if (result.kind === 'query') {
          assertValidExecutableQuery(result.node);
          for (const surface of collectTermNodes(result.node)) {
            expect(isStopWord(surface)).toBe(false);
            expect(surface).toBe(surface.toLowerCase());
          }
        }
      }),
      FC_PARAMS,
    );
  });

  test('phrase offsets are strictly increasing within 0..n-1', () => {
    fc.assert(
      fc.property(fc.array(anyWordArb, { minLength: 1, maxLength: 6 }), (words) => {
        const result = analyzeQuery({ type: 'phrase', terms: words });
        if (result.kind === 'query') {
          expect(result.node.type).toBe('phrase');
          if (result.node.type === 'phrase') {
            let prev = -1;
            for (const term of result.node.terms) {
              expect(term.offset).toBeGreaterThan(prev);
              expect(term.offset).toBeGreaterThanOrEqual(0);
              expect(term.offset).toBeLessThan(words.length);
              prev = term.offset;
            }
          }
        }
      }),
      FC_PARAMS,
    );
  });

  test('returns stop-words-only for any AST composed solely of stop words', () => {
    fc.assert(
      fc.property(stopOnlyAstArb, (ast) => {
        expect(analyzeQuery(ast)).toStrictEqual({ kind: 'stop-words-only' });
      }),
      FC_PARAMS,
    );
  });

  test('stop-word-only subtrees act as identity operands for AND and OR', () => {
    fc.assert(
      fc.property(mixedAstArb, stopOnlyAstArb, (sub, sw) => {
        const expected = analyzeQuery(sub);

        expect(analyzeQuery({ type: 'and', left: sub, right: sw })).toStrictEqual(expected);
        expect(analyzeQuery({ type: 'and', left: sw, right: sub })).toStrictEqual(expected);
        expect(analyzeQuery({ type: 'or', left: sub, right: sw })).toStrictEqual(expected);
        expect(analyzeQuery({ type: 'or', left: sw, right: sub })).toStrictEqual(expected);
      }),
      FC_PARAMS,
    );
  });

  test('is deterministic and does not mutate frozen input ASTs', () => {
    fc.assert(
      fc.property(mixedAstArb, (ast) => {
        const frozen = deepFreezeAst(ast);
        const first = analyzeQuery(frozen);
        const second = analyzeQuery(frozen);

        expect(second).toStrictEqual(first);
      }),
      FC_PARAMS,
    );
  });

  test('agrees with TextAnalyzer on single-token lowercase word sequences', () => {
    const textAnalyzer = new TextAnalyzer();
    const safeLowerWordArb = fc.oneof(
      fc.constantFrom(...STOP_WORDS_SAMPLE),
      fc.constantFrom('cat', 'cats', 'dog', 'running', 'connect', 'operational', 'realization'),
    );

    fc.assert(
      fc.property(fc.array(safeLowerWordArb, { minLength: 1, maxLength: 8 }), (words) => {
        const analyzed = analyzeQuery({ type: 'phrase', terms: words });
        const textTokens = textAnalyzer.analyze(words.join(' '));

        if (textTokens.length === 0) {
          expect(analyzed).toStrictEqual({ kind: 'stop-words-only' });
        } else {
          expect(analyzed).toStrictEqual({
            kind: 'query',
            node: {
              type: 'phrase',
              terms: textTokens.map((t) => ({
                value: t.term,
                offset: t.position - 1,
                surface: words[t.position - 1]!,
              })),
            },
          });
        }
      }),
      FC_PARAMS,
    );
  });
});
