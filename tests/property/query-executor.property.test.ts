import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { SearchEngine } from '../../src/application/search-engine/public-api.js';
import {
  isStopWord,
  stem,
  tokenize,
  type IToken,
} from '../../src/domain/text-analyzer/public-api.js';
import {
  FC_ENGINE_PARAMS,
  nonEmptyQuerySafeWordArb,
  querySafeWordArb,
} from './arbitraries.js';

type SpecNode =
  | { readonly type: 'word'; readonly word: string }
  | { readonly type: 'phrase'; readonly words: readonly string[] }
  | { readonly type: 'not'; readonly operand: SpecNode }
  | { readonly type: 'and'; readonly left: SpecNode; readonly right: SpecNode }
  | { readonly type: 'implicitAnd'; readonly left: SpecNode; readonly right: SpecNode }
  | { readonly type: 'or'; readonly left: SpecNode; readonly right: SpecNode };

const searchableWordArb: fc.Arbitrary<string> = nonEmptyQuerySafeWordArb.filter(
  (w) => tokenize(w).length >= 1,
);

const leafSpecArb: fc.Arbitrary<SpecNode> = fc.oneof(
  searchableWordArb.map((word): SpecNode => ({ type: 'word', word })),
  fc
    .array(searchableWordArb, { minLength: 1, maxLength: 4 })
    .map((words): SpecNode => ({ type: 'phrase', words })),
);

function buildSpecNodeArb(maxDepth: number): fc.Arbitrary<SpecNode> {
  if (maxDepth <= 0) {
    return leafSpecArb;
  }
  const child = buildSpecNodeArb(maxDepth - 1);
  return fc.oneof(
    { weight: 3, arbitrary: leafSpecArb },
    { weight: 1, arbitrary: child.map((operand): SpecNode => ({ type: 'not', operand })) },
    {
      weight: 2,
      arbitrary: fc
        .tuple(child, child)
        .map(([left, right]): SpecNode => ({ type: 'and', left, right })),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(child, child)
        .map(([left, right]): SpecNode => ({ type: 'implicitAnd', left, right })),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(child, child)
        .map(([left, right]): SpecNode => ({ type: 'or', left, right })),
    },
  );
}

const specNodeArb: fc.Arbitrary<SpecNode> = buildSpecNodeArb(3);

function precedence(node: SpecNode): number {
  switch (node.type) {
    case 'word':
    case 'phrase':
      return 3;
    case 'not':
      return 2;
    case 'and':
    case 'implicitAnd':
      return 1;
    case 'or':
      return 0;
  }
}

function renderFull(node: SpecNode): string {
  switch (node.type) {
    case 'word':
      return node.word;
    case 'phrase':
      return `"${node.words.join(' ')}"`;
    case 'not':
      return `(NOT ${renderFull(node.operand)})`;
    case 'and':
      return `(${renderFull(node.left)} AND ${renderFull(node.right)})`;
    case 'implicitAnd':
      return `(${renderFull(node.left)} ${renderFull(node.right)})`;
    case 'or':
      return `(${renderFull(node.left)} OR ${renderFull(node.right)})`;
  }
}

function renderMinimal(node: SpecNode): string {
  switch (node.type) {
    case 'word':
      return node.word;
    case 'phrase':
      return `"${node.words.join(' ')}"`;
    case 'not': {
      const child = renderMinimal(node.operand);
      return precedence(node.operand) < 2 ? `NOT (${child})` : `NOT ${child}`;
    }
    case 'and':
    case 'implicitAnd': {
      const left =
        precedence(node.left) < 1 ? `(${renderMinimal(node.left)})` : renderMinimal(node.left);
      const right =
        precedence(node.right) <= 1 ? `(${renderMinimal(node.right)})` : renderMinimal(node.right);
      return node.type === 'and' ? `${left} AND ${right}` : `${left} ${right}`;
    }
    case 'or': {
      const left = renderMinimal(node.left);
      const right =
        precedence(node.right) === 0 ? `(${renderMinimal(node.right)})` : renderMinimal(node.right);
      return `${left} OR ${right}`;
    }
  }
}

function evalRawTokensNaive(
  rawTokens: readonly IToken[],
  docsTokens: readonly (readonly IToken[])[],
): boolean[] | 'vanished' {
  if (rawTokens.length === 1) {
    const token = rawTokens[0]!.term;
    if (isStopWord(token)) {
      return 'vanished';
    }
    const targetStem = stem(token);
    return docsTokens.map((doc) => doc.some((t) => !isStopWord(t.term) && stem(t.term) === targetStem));
  }

  const clauses = rawTokens
    .map((t, offset) => (isStopWord(t.term) ? null : { stem: stem(t.term), offset }))
    .filter((c): c is { stem: string; offset: number } => c !== null);

  if (clauses.length === 0) {
    return 'vanished';
  }

  return docsTokens.map((doc) => {
    const posToStem = new Map<number, string>();
    for (const t of doc) {
      if (!isStopWord(t.term)) {
        posToStem.set(t.position, stem(t.term));
      }
    }
    const lead = clauses[0]!;
    for (const t of doc) {
      if (isStopWord(t.term) || stem(t.term) !== lead.stem) {
        continue;
      }
      const basePos = t.position - lead.offset;
      if (clauses.every((c) => posToStem.get(basePos + c.offset) === c.stem)) {
        return true;
      }
    }
    return false;
  });
}

function evaluateNaive(
  node: SpecNode,
  docsTokens: readonly (readonly IToken[])[],
): boolean[] | 'vanished' {
  switch (node.type) {
    case 'word':
      return evalRawTokensNaive(tokenize(node.word), docsTokens);
    case 'phrase':
      return evalRawTokensNaive(tokenize(node.words.join(' ')), docsTokens);
    case 'not': {
      const inner = evaluateNaive(node.operand, docsTokens);
      return inner === 'vanished' ? 'vanished' : inner.map((matched) => !matched);
    }
    case 'and':
    case 'implicitAnd': {
      const left = evaluateNaive(node.left, docsTokens);
      const right = evaluateNaive(node.right, docsTokens);
      if (left === 'vanished') return right;
      if (right === 'vanished') return left;
      return left.map((matched, i) => matched && right[i]!);
    }
    case 'or': {
      const left = evaluateNaive(node.left, docsTokens);
      const right = evaluateNaive(node.right, docsTokens);
      if (left === 'vanished') return right;
      if (right === 'vanished') return left;
      return left.map((matched, i) => matched || right[i]!);
    }
  }
}

function toCollection(texts: readonly string[]): Array<{ source: string; rawText: string }> {
  return texts.map((rawText, idx) => ({
    source: `doc-${String(idx).padStart(2, '0')}.txt`,
    rawText,
  }));
}

const collectionArb: fc.Arbitrary<Array<{ source: string; rawText: string }>> = fc
  .array(
    fc.oneof(
      fc.constant(''),
      fc.constant('the and of'),
      fc.array(querySafeWordArb, { minLength: 1, maxLength: 10 }).map((words) => words.join(' ')),
    ),
    { minLength: 6, maxLength: 18 },
  )
  .map(toCollection);

const cutPhraseCaseArb: fc.Arbitrary<{
  docs: Array<{ source: string; rawText: string }>;
  spec: SpecNode;
}> = fc
  .array(fc.array(searchableWordArb, { minLength: 3, maxLength: 12 }), {
    minLength: 2,
    maxLength: 8,
  })
  .chain((documents) =>
    fc
      .tuple(fc.nat({ max: documents.length - 1 }), fc.integer({ min: 2, max: 4 }), fc.nat())
      .map(([docIndex, size, start]) => {
        const words = documents[docIndex]!;
        const length = Math.min(size, words.length);
        const from = start % (words.length - length + 1);
        return {
          docs: toCollection(documents.map((doc) => doc.join(' '))),
          spec: { type: 'phrase', words: words.slice(from, from + length) },
        };
      }),
  );

function expectNaiveMatches(
  engine: SearchEngine,
  docs: ReadonlyArray<{ readonly rawText: string }>,
  spec: SpecNode,
): void {
  const docsTokens = docs.map((d) => tokenize(d.rawText));
  const expected = evaluateNaive(spec, docsTokens);

  for (const query of [renderFull(spec), renderMinimal(spec)]) {
    const result = engine.search(query, { topK: docs.length + 1 });

    if (expected === 'vanished') {
      expect(result.status).toBe('stop-words-only');
      expect(result.totalHits).toBe(0);
    } else {
      expect(result.status).toBe('ok');
      const expectedDocIds = expected
        .map((matched, idx) => (matched ? idx : -1))
        .filter((idx) => idx >= 0);
      const actualDocIds = result.hits.map((h) => Number(h.docId)).sort((a, b) => a - b);

      expect(result.totalHits).toBe(expectedDocIds.length);
      expect(actualDocIds).toStrictEqual(expectedDocIds);
    }
  }
}

describe('Property QueryExecutor', () => {
  test('matches naive document-by-document evaluation for full and minimal parenthesization', () => {
    fc.assert(
      fc.property(collectionArb, specNodeArb, (docs, spec) => {
        const engine = new SearchEngine({ clock: () => 0 });
        engine.indexDocuments(docs);

        expectNaiveMatches(engine, docs, spec);
      }),
      FC_ENGINE_PARAMS,
    );
  });

  test('matches naive evaluation for phrases of consecutive words cut from the indexed documents', () => {
    let generated = 0;
    let matching = 0;

    fc.assert(
      fc.property(cutPhraseCaseArb, ({ docs, spec }) => {
        const engine = new SearchEngine({ clock: () => 0 });
        engine.indexDocuments(docs);
        const expected = evaluateNaive(spec, docs.map((d) => tokenize(d.rawText)));

        generated += 1;
        if (expected !== 'vanished' && expected.includes(true)) {
          matching += 1;
        }
        expectNaiveMatches(engine, docs, spec);
      }),
      FC_ENGINE_PARAMS,
    );

    expect(matching).toBeGreaterThanOrEqual(0.9 * generated);
  });

  test('matches naive evaluation on an index of several segments with deleted documents', () => {
    fc.assert(
      fc.property(
        collectionArb,
        specNodeArb,
        fc.array(fc.nat(), { minLength: 1, maxLength: 4 }),
        (docs, spec, cuts) => {
          const engine = new SearchEngine({ clock: () => 0, mergePolicy: { mergeFactor: 2 } });
          const bounds = [...new Set([0, ...cuts.map((cut) => cut % docs.length), docs.length])].sort(
            (a, b) => a - b,
          );
          const deleted: string[] = [];

          for (let i = 0; i + 1 < bounds.length; i += 1) {
            const extra = {
              source: `deleted-${i}.txt`,
              rawText: docs[(bounds[i]! + 1) % docs.length]!.rawText,
            };
            deleted.push(extra.source);
            const batchDocs = [...docs.slice(bounds[i], bounds[i + 1]), extra];
            if (i === 0) {
              engine.indexDocuments(batchDocs);
            } else {
              engine.addDocuments(batchDocs);
            }
          }
          for (const source of deleted) {
            expect(engine.delete(source)).toBe(true);
          }

          expect(engine.stats().documentCount).toBe(docs.length);
          expectNaiveMatches(engine, docs, spec);
        },
      ),
      FC_ENGINE_PARAMS,
    );
  });

  test('satisfies boolean set algebra identities (subset, commutativity, De Morgan)', () => {
    const docIdsOf = (engine: SearchEngine, query: string, limit: number): Set<number> | null => {
      const res = engine.search(query, { topK: limit });
      if (res.status !== 'ok') return null;
      return new Set(res.hits.map((h) => Number(h.docId)));
    };

    fc.assert(
      fc.property(collectionArb, specNodeArb, specNodeArb, (docs, specA, specB) => {
        const engine = new SearchEngine({ clock: () => 0 });
        engine.indexDocuments(docs);

        const qA = renderFull(specA);
        const qB = renderFull(specB);
        const setA = docIdsOf(engine, qA, docs.length);
        const setB = docIdsOf(engine, qB, docs.length);
        if (setA === null || setB === null) {
          return;
        }

        const andAB = docIdsOf(engine, `${qA} AND ${qB}`, docs.length)!;
        const andBA = docIdsOf(engine, `${qB} AND ${qA}`, docs.length)!;
        const orAB = docIdsOf(engine, `${qA} OR ${qB}`, docs.length)!;
        const orBA = docIdsOf(engine, `${qB} OR ${qA}`, docs.length)!;

        expect(andAB).toStrictEqual(andBA);
        expect(orAB).toStrictEqual(orBA);

        for (const id of andAB) {
          expect(setA.has(id)).toBe(true);
          expect(setB.has(id)).toBe(true);
        }
        for (const id of setA) {
          expect(orAB.has(id)).toBe(true);
        }

        const notAorB = docIdsOf(engine, `NOT (${qA} OR ${qB})`, docs.length)!;
        const notAandNotB = docIdsOf(engine, `(NOT ${qA}) AND (NOT ${qB})`, docs.length)!;
        expect(notAorB).toStrictEqual(notAandNotB);
      }),
      FC_ENGINE_PARAMS,
    );
  });
});
