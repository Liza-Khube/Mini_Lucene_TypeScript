import { mkdir, readFile, readdir, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  DEFAULT_TOP_K,
  SearchEngine,
  type IDocumentInput,
  type SearchResult,
} from '../../../../src/application/search-engine/public-api.js';
import { RANKING_CORPUS, README_CORPUS, createTempCorpus } from './fixtures.js';

const RELATIVE_TMP = relative(process.cwd(), tmpdir());
const canUseRelativeTmpPath = RELATIVE_TMP !== '' && !isAbsolute(RELATIVE_TMP);

describe('Application SearchEngine', () => {
  describe('defaults and constructor options', () => {
    test('should set DEFAULT_TOP_K to 10', () => {
      expect(DEFAULT_TOP_K).toBe(10);
    });

    test('should snapshot bm25 options defensively so later caller mutations have no effect', () => {
      const bm25Options = { k1: 1.5, b: 0.5 };
      const engine = new SearchEngine({ bm25: bm25Options });
      bm25Options.k1 = 99;
      bm25Options.b = 0;

      const snapshotEngine = new SearchEngine({ bm25: { k1: 1.5, b: 0.5 } });
      engine.indexDocuments(README_CORPUS);
      snapshotEngine.indexDocuments(README_CORPUS);

      expect(engine.search('people').hits).toStrictEqual(snapshotEngine.search('people').hits);
    });

    test('should find every matching document with finite scores at the largest accepted k1', () => {
      const engine = new SearchEngine({ bm25: { k1: 1e6, b: 1 } });
      engine.indexDocuments([
        { source: 'a.txt', rawText: 'cat dog' },
        { source: 'b.txt', rawText: 'cat cat bird' },
      ]);

      const result = engine.search('cat');

      expect(result.totalHits).toBe(2);
      expect(result.hits.map((hit) => hit.source)).toStrictEqual(['b.txt', 'a.txt']);
      expect(result.hits.every((hit) => Number.isFinite(hit.score))).toBe(true);
    });

    test('should measure positive durationMs using the injected clock', () => {
      const times = [100, 107.5, 200, 203.25];
      let call = 0;
      const engine = new SearchEngine({ clock: () => times[call++]! });

      const indexResult = engine.indexDocuments(README_CORPUS);
      const searchResult = engine.search('people');

      expect(indexResult.durationMs).toBe(7.5);
      expect(searchResult.durationMs).toBe(3.25);
    });

    test('should clamp negative clock deltas to 0 for durationMs', () => {
      const times = [100, 90, 200, 180];
      let call = 0;
      const engine = new SearchEngine({ clock: () => times[call++]! });

      const indexResult = engine.indexDocuments(README_CORPUS);
      const searchResult = engine.search('people');

      expect(indexResult.durationMs).toBe(0);
      expect(searchResult.durationMs).toBe(0);
    });
  });

  describe('lifecycle and stats', () => {
    test('should start unindexed and become indexed after indexDocuments', () => {
      const engine = new SearchEngine();

      expect(engine.isIndexed).toBe(false);

      const indexResult = engine.indexDocuments(README_CORPUS);

      expect(engine.isIndexed).toBe(true);
      expect(indexResult.documentCount).toBe(4);
      expect(indexResult.termCount).toBeGreaterThan(0);
      expect(indexResult.durationMs).toBeGreaterThanOrEqual(0);
      expect(engine.stats()).toStrictEqual({
        documentCount: indexResult.documentCount,
        termCount: indexResult.termCount,
        indexSizeBytes: expect.any(Number),
        segmentCount: 1,
        deletedCount: 0,
      });
    });

    test('should replace the previous index completely when re-indexed', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'old.txt', rawText: 'ancient mammoth fossil' }]);
      expect(engine.search('mammoth').totalHits).toBe(1);

      engine.indexDocuments([{ source: 'new.txt', rawText: 'modern rocket science' }]);

      expect(engine.stats().documentCount).toBe(1);
      expect(engine.search('mammoth').totalHits).toBe(0);
      expect(engine.search('rocket').hits.map((hit) => hit.source)).toStrictEqual(['new.txt']);
    });

    test('should assign deterministic DocIds sorted by source without mutating caller input', () => {
      const input: IDocumentInput[] = [
        { source: 'c.txt', rawText: 'alpha' },
        { source: 'a.txt', rawText: 'alpha' },
        { source: 'b.txt', rawText: 'alpha' },
      ];
      const frozenInput = Object.freeze([...input]);

      const engineA = new SearchEngine();
      engineA.indexDocuments(frozenInput);

      const engineB = new SearchEngine();
      engineB.indexDocuments([...input].reverse());

      expect(input.map((doc) => doc.source)).toStrictEqual(['c.txt', 'a.txt', 'b.txt']);
      expect(
        engineA.search('alpha').hits.map((h) => ({ docId: h.docId, source: h.source })),
      ).toStrictEqual([
        { docId: 0, source: 'a.txt' },
        { docId: 1, source: 'b.txt' },
        { docId: 2, source: 'c.txt' },
      ]);
      expect(engineB.search('alpha').hits).toStrictEqual(
        engineA.search('alpha').hits.map((hit) => ({ ...hit })),
      );
    });

    test('should allow indexing an empty document collection', () => {
      const emptyEngine = new SearchEngine();
      const emptyStats = emptyEngine.indexDocuments([]);

      expect(emptyEngine.isIndexed).toBe(true);
      expect(emptyStats.documentCount).toBe(0);
      expect(emptyStats.termCount).toBe(0);
      expect(emptyEngine.search('cat').totalHits).toBe(0);
    });
  });

  describe('directory indexing', () => {
    test('should index .txt files recursively, skip non-.txt files, and search them accurately', async () => {
      const corpus = await createTempCorpus({
        'doc003.txt': 'many people gather and people share stories people love',
        'nested/doc001.txt': 'soup and people eat warm soup',
        'nested/doc004.TXT': 'kind people live here',
        'ignore.md': 'people ignore markdown',
        'nested/meta.json': '{"people": true}',
      });

      try {
        const engine = new SearchEngine();
        const result = await engine.index(corpus.dirPath);

        expect(engine.isIndexed).toBe(true);
        expect(result.documentCount).toBe(3);
        expect(result.skippedFiles).toHaveLength(2);
        expect(result.skippedFiles.map((file) => file.reason)).toStrictEqual([
          'Unsupported file format (only .txt files are supported)',
          'Unsupported file format (only .txt files are supported)',
        ]);
        expect(result.durationMs).toBeGreaterThanOrEqual(0);

        const searchResult = engine.search('people AND NOT soup');
        expect(searchResult.status).toBe('ok');
        expect(searchResult.totalHits).toBe(2);
        expect(searchResult.hits.map((hit) => hit.rank)).toStrictEqual([1, 2]);
        expect(searchResult.hits[0]!.matches).toStrictEqual([
          { term: 'people', indexedTerm: 'peopl', positions: [2, 5, 8] },
        ]);
      } finally {
        await corpus.cleanup();
      }
    });

    test.skipIf(!canUseRelativeTmpPath)(
      'should support relative directory paths when indexing on the same drive',
      async () => {
        const corpus = await createTempCorpus({
          'a.txt': 'people enjoy search',
        });

        try {
          const relativeDir = relative(process.cwd(), corpus.dirPath);
          const normalizedRelative = relativeDir.replaceAll('\\', '/');
          const engine = new SearchEngine();
          const result = await engine.index(normalizedRelative);

          expect(result.documentCount).toBe(1);
          const searchResult = engine.search('people');
          expect(searchResult.hits[0]!.source).toBe(`${normalizedRelative}/a.txt`);
        } finally {
          await corpus.cleanup();
        }
      },
    );

    test('should produce valid empty index for directory with no .txt files', async () => {
      const corpus = await createTempCorpus({
        'notes.md': 'not indexed',
      });

      try {
        const engine = new SearchEngine();
        const result = await engine.index(corpus.dirPath);

        expect(engine.isIndexed).toBe(true);
        expect(result.documentCount).toBe(0);
        expect(result.termCount).toBe(0);
        expect(result.skippedFiles).toHaveLength(1);
      } finally {
        await corpus.cleanup();
      }
    });

    test('should filter .txt extension case-insensitively and skip edge-case non-.txt filenames', async () => {
      const corpus = await createTempCorpus({
        'Report.Txt': 'valid report content',
        'archive.tar.txt': 'valid archive content',
        'doc.txt.bak': 'backup should be skipped',
        README: 'readme should be skipped',
        '.txt': 'dotfile should be skipped',
      });

      try {
        const engine = new SearchEngine();
        const result = await engine.index(corpus.dirPath);

        expect(result.documentCount).toBe(2);
        expect(engine.search('valid').hits.map((hit) => hit.source).sort()).toStrictEqual(
          [join(corpus.dirPath, 'Report.Txt'), join(corpus.dirPath, 'archive.tar.txt')].sort(),
        );
        expect(result.skippedFiles).toStrictEqual([
          {
            path: join(corpus.dirPath, '.txt'),
            reason: 'Unsupported file format (only .txt files are supported)',
          },
          {
            path: join(corpus.dirPath, 'README'),
            reason: 'Unsupported file format (only .txt files are supported)',
          },
          {
            path: join(corpus.dirPath, 'doc.txt.bak'),
            reason: 'Unsupported file format (only .txt files are supported)',
          },
        ]);
      } finally {
        await corpus.cleanup();
      }
    });

    test.each([
      {
        label: 'platform separator',
        formatInputDir: (dirPath: string) => `${dirPath}${sep}${sep}`,
        formatExpectedSource: (dirPath: string) => join(dirPath, 'sub', 'a.txt'),
      },
      {
        label: 'trailing forward slashes',
        formatInputDir: (dirPath: string) => `${dirPath.replaceAll('\\', '/')}///`,
        formatExpectedSource: (dirPath: string) => `${dirPath.replaceAll('\\', '/')}/sub/a.txt`,
      },
    ])(
      'should normalize $label when formatting indexed document sources',
      async ({ formatInputDir, formatExpectedSource }) => {
        const corpus = await createTempCorpus({
          'sub/a.txt': 'alpha',
        });

        try {
          const engine = new SearchEngine();
          await engine.index(formatInputDir(corpus.dirPath));

          expect(engine.search('alpha').hits.map((hit) => hit.source)).toStrictEqual([
            formatExpectedSource(corpus.dirPath),
          ]);
        } finally {
          await corpus.cleanup();
        }
      },
    );

    test('should assign DocIds by the relative path joined with "/" on every platform', async () => {
      const corpus = await createTempCorpus({
        'a0.txt': 'alpha',
        'a/b.txt': 'alpha',
        'a-c.txt': 'alpha',
      });

      try {
        const engine = new SearchEngine();
        await engine.index(corpus.dirPath);

        expect(
          engine.search('alpha').hits.map((hit) => ({ docId: hit.docId, source: hit.source })),
        ).toStrictEqual([
          { docId: 0, source: join(corpus.dirPath, 'a-c.txt') },
          { docId: 1, source: join(corpus.dirPath, 'a', 'b.txt') },
          { docId: 2, source: join(corpus.dirPath, 'a0.txt') },
        ]);
      } finally {
        await corpus.cleanup();
      }
    });

    test('should follow directory symlinks, break cycles, and skip broken symlinks', async () => {
      const corpus = await createTempCorpus({
        'root.txt': 'signal root',
        'sub/nested.txt': 'signal nested',
      });
      const external = await createTempCorpus({
        'linked.txt': 'signal external',
      });

      try {
        await symlink(external.dirPath, join(corpus.dirPath, 'linked-dir'), 'junction');
        await symlink(corpus.dirPath, join(corpus.dirPath, 'sub', 'loop'), 'junction');

        const doomedDir = join(corpus.dirPath, 'doomed');
        await mkdir(doomedDir);
        const brokenLinkPath = join(corpus.dirPath, 'broken-link');
        await symlink(doomedDir, brokenLinkPath, 'junction');
        await rm(doomedDir, { recursive: true, force: true });

        const engine = new SearchEngine();
        const result = await engine.index(corpus.dirPath);

        expect(result.documentCount).toBe(3);
        expect(engine.search('external').hits.map((hit) => hit.source)).toStrictEqual([
          join(corpus.dirPath, 'linked-dir', 'linked.txt'),
        ]);
        expect(result.skippedFiles).toStrictEqual([
          { path: brokenLinkPath, reason: 'Broken symbolic link' },
        ]);
      } finally {
        await corpus.cleanup();
        await external.cleanup();
      }
    });

    test('should read a subdirectory once when a link inside it points back to it', async () => {
      const corpus = await createTempCorpus({ 'sub/nested.txt': 'signal nested' });

      try {
        await symlink(join(corpus.dirPath, 'sub'), join(corpus.dirPath, 'sub', 'loop'), 'junction');

        const engine = new SearchEngine();
        const result = await engine.index(corpus.dirPath);

        expect(result.documentCount).toBe(1);
        expect(engine.search('nested').hits.map((hit) => hit.source)).toStrictEqual([
          join(corpus.dirPath, 'sub', 'nested.txt'),
        ]);
        expect(result.skippedFiles).toStrictEqual([]);
      } finally {
        await corpus.cleanup();
      }
    });
  });

  describe('search behavior', () => {
    test('should match readme.md people AND NOT soup scenario with ranks, exact BM25 scores, and positions', () => {
      const idf = Math.log(1 + 1.5 / 3.5);
      const doc3ExpectedScore = (idf * 3 * 2.2) / (3 + 1.2 * (0.25 + 0.75 * (8 / 5.5)));
      const doc4ExpectedScore = (idf * 1 * 2.2) / (1 + 1.2 * (0.25 + 0.75 * (6 / 5.5)));

      const engine = new SearchEngine();
      engine.indexDocuments(README_CORPUS);

      const result = engine.search('people AND NOT soup');
      expect(result.status).toBe('ok');

      expect(result.query).toBe('people AND NOT soup');
      expect(result.totalHits).toBe(2);
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
      expect(result.hits).toHaveLength(2);

      const [first, second] = result.hits;
      expect(first!.rank).toBe(1);
      expect(first!.source).toBe('./docs/doc003.txt');
      expect(first!.score).toBeCloseTo(doc3ExpectedScore, 10);
      expect(first!.matches).toStrictEqual([
        { term: 'people', indexedTerm: 'peopl', positions: [2, 5, 8] },
      ]);

      expect(second!.rank).toBe(2);
      expect(second!.source).toBe('./docs/doc004.txt');
      expect(second!.score).toBeCloseTo(doc4ExpectedScore, 10);
      expect(second!.matches).toStrictEqual([
        { term: 'people', indexedTerm: 'peopl', positions: [2] },
      ]);
    });

    test('should execute phrase queries and return matches for phrase terms', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'match.txt', rawText: 'a brown pillow' },
        { source: 'other.txt', rawText: 'a brown table' },
      ]);

      const result = engine.search('"brown pillows"');
      expect(result.status).toBe('ok');
      expect(result.hits.map((h) => h.source)).toStrictEqual(['match.txt']);
      expect(result.hits[0]!.matches).toStrictEqual([
        { term: 'brown', indexedTerm: 'brown', positions: [2] },
        { term: 'pillows', indexedTerm: 'pillow', positions: [3] },
      ]);
    });

    test('should include only positive matched terms present in each hit document', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'only-cat.txt', rawText: 'cat alone' },
        { source: 'only-dog.txt', rawText: 'dog alone' },
        { source: 'both.txt', rawText: 'cat dog' },
      ]);

      const orResult = engine.search('cats OR dogs');
      const bySource = new Map(orResult.hits.map((hit) => [hit.source, hit]));

      expect(bySource.get('only-cat.txt')!.matches).toStrictEqual([
        { term: 'cats', indexedTerm: 'cat', positions: [1] },
      ]);
      expect(bySource.get('only-dog.txt')!.matches).toStrictEqual([
        { term: 'dogs', indexedTerm: 'dog', positions: [1] },
      ]);
      expect(bySource.get('both.txt')!.matches).toStrictEqual([
        { term: 'cats', indexedTerm: 'cat', positions: [1] },
        { term: 'dogs', indexedTerm: 'dog', positions: [2] },
      ]);
    });

    test('should return score 0 and empty matches for pure NOT queries', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'a.txt', rawText: 'cat' },
        { source: 'b.txt', rawText: 'dog' },
      ]);

      expect(engine.search('NOT cat').hits).toStrictEqual([
        { rank: 1, docId: 1, source: 'b.txt', score: 0, matches: [] },
      ]);
    });

    test('should score a document found only through NOT in a mixed query by the positive query terms it contains', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'a.txt', rawText: 'dog' },
        { source: 'b.txt', rawText: 'cat dog red green blue yellow silver white brown black' },
        { source: 'c.txt', rawText: 'cat' },
      ]);
      const idf = Math.log(1 + 1.5 / 2.5);
      const termScore = (length: number): number =>
        (idf * 2.2) / (1 + 1.2 * (0.25 + 0.75 * (length / 4)));

      const result = engine.search('NOT cat OR (cat AND dog)');
      const topOne = engine.search('NOT cat OR (cat AND dog)', { topK: 1 });

      expect(result.hits.map(({ source, matches }) => ({ source, matches }))).toStrictEqual([
        { source: 'a.txt', matches: [{ term: 'dog', indexedTerm: 'dog', positions: [1] }] },
        {
          source: 'b.txt',
          matches: [
            { term: 'cat', indexedTerm: 'cat', positions: [1] },
            { term: 'dog', indexedTerm: 'dog', positions: [2] },
          ],
        },
      ]);
      expect(result.hits[0]!.score).toBeCloseTo(termScore(1), 10);
      expect(result.hits[1]!.score).toBeCloseTo(2 * termScore(10), 10);
      expect(result.hits.map((hit) => hit.score.toFixed(4))).toStrictEqual(['0.6780', '0.5825']);
      expect(topOne.hits.map((hit) => hit.source)).toStrictEqual(['a.txt']);
    });

    test('should score 0 a document found only through NOT in a mixed query when it has no positive query term', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'a.txt', rawText: 'bird' },
        { source: 'b.txt', rawText: 'cat dog' },
        { source: 'c.txt', rawText: 'cat' },
      ]);
      const catIdf = Math.log(1 + 1.5 / 2.5);
      const dogIdf = Math.log(1 + 2.5 / 1.5);
      const lengthNorm = 1.2 * (0.25 + 0.75 * (2 / (4 / 3)));

      const result = engine.search('NOT cat OR (cat AND dog)');

      expect(result.hits.map(({ source, matches }) => ({ source, matches }))).toStrictEqual([
        {
          source: 'b.txt',
          matches: [
            { term: 'cat', indexedTerm: 'cat', positions: [1] },
            { term: 'dog', indexedTerm: 'dog', positions: [2] },
          ],
        },
        { source: 'a.txt', matches: [] },
      ]);
      expect(result.hits[0]!.score).toBeCloseTo(((catIdf + dogIdf) * 2.2) / (1 + lengthNorm), 10);
      expect(result.hits[1]!.score).toBe(0);
    });

    test('should treat double negation as a positive match in hits and matches', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'a.txt', rawText: 'cat' },
        { source: 'b.txt', rawText: 'dog' },
      ]);

      const doubleNot = engine.search('NOT (cats AND NOT dogs)');
      expect(doubleNot.hits.map((h) => ({ source: h.source, matches: h.matches }))).toStrictEqual([
        {
          source: 'b.txt',
          matches: [{ term: 'dogs', indexedTerm: 'dog', positions: [1] }],
        },
      ]);
    });

    test('should deduplicate query terms that stem to the same indexed term while keeping first surface', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'a.txt', rawText: 'cat' }]);

      expect(engine.search('cats AND cat').hits[0]!.matches).toStrictEqual([
        { term: 'cats', indexedTerm: 'cat', positions: [1] },
      ]);
    });

    test('should ignore a negated surface form when choosing display term for the same stem', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'a.txt', rawText: 'cats sleep' }]);

      const result = engine.search('NOT cats OR cat');
      expect(result.hits[0]!.matches).toStrictEqual([
        { term: 'cat', indexedTerm: 'cat', positions: [1] },
      ]);
    });

    test('should ignore a stop word sharing a stem with a content word when choosing display term', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'a.txt', rawText: 'ar' }]);

      const result = engine.search('are ar');
      expect(result.hits[0]!.matches).toStrictEqual([
        { term: 'ar', indexedTerm: 'ar', positions: [1] },
      ]);
    });

    test('should cap hits at DEFAULT_TOP_K when topK is omitted', () => {
      const engine = new SearchEngine();
      engine.indexDocuments(RANKING_CORPUS);

      const defaultResult = engine.search('cat');
      expect(defaultResult.totalHits).toBe(15);
      expect(defaultResult.hits).toHaveLength(DEFAULT_TOP_K);
      expect(defaultResult.hits.map((h) => h.rank)).toStrictEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    test('should use configured defaultTopK when per-search topK is omitted', () => {
      const engine = new SearchEngine({ defaultTopK: 3 });
      engine.indexDocuments(RANKING_CORPUS);

      expect(engine.search('cat').hits).toHaveLength(3);
    });

    test.each([
      { topK: 5, expectedCount: 5 },
      { topK: 100, expectedCount: 15 },
      { topK: 0, expectedCount: 0 },
    ])(
      'should override defaultTopK with per-search topK=$topK (returning $expectedCount hits)',
      ({ topK, expectedCount }) => {
        const engine = new SearchEngine({ defaultTopK: 3 });
        engine.indexDocuments(RANKING_CORPUS);

        const result = engine.search('cat', { topK });
        expect(result.totalHits).toBe(15);
        expect(result.hits).toHaveLength(expectedCount);
      },
    );

    test('should rank higher tf first with default BM25 options', () => {
      const idf = Math.log(1 + 0.5 / 2.5);
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'one.txt', rawText: 'cat pad pad pad' },
        { source: 'many.txt', rawText: 'cat cat cat cat' },
      ]);

      const hits = engine.search('cat').hits;
      expect(hits.map((h) => h.source)).toStrictEqual(['many.txt', 'one.txt']);
      expect(hits[0]!.score).toBeCloseTo((idf * 4 * 2.2) / (4 + 1.2), 10);
      expect(hits[1]!.score).toBeCloseTo((idf * 1 * 2.2) / (1 + 1.2), 10);
    });

    test('should give equal binary-match scores when bm25 has k1=0 and b=0', () => {
      const idf = Math.log(1 + 0.5 / 2.5);
      const engine = new SearchEngine({ bm25: { k1: 0, b: 0 } });
      engine.indexDocuments([
        { source: 'one.txt', rawText: 'cat pad pad pad' },
        { source: 'many.txt', rawText: 'cat cat cat cat' },
      ]);

      const hits = engine.search('cat').hits;
      expect(hits.map((h) => h.source)).toStrictEqual(['many.txt', 'one.txt']);
      expect(hits[0]!.score).toBeCloseTo(idf, 10);
      expect(hits[1]!.score).toBeCloseTo(idf, 10);
    });

    test.each([
      { query: '', status: 'empty-query' as const, message: 'Query is empty' },
      { query: '   ', status: 'empty-query' as const, message: 'Query is empty' },
      { query: '!!!', status: 'empty-query' as const, message: 'Query is empty' },
      { query: 'кіт', status: 'empty-query' as const, message: 'Query is empty' },
      { query: '""', status: 'empty-query' as const, message: 'Query is empty' },
      { query: '"!!!"', status: 'empty-query' as const, message: 'Query is empty' },
      { query: '"кіт"', status: 'empty-query' as const, message: 'Query is empty' },
      {
        query: 'the',
        status: 'stop-words-only' as const,
        message: 'Query contains only stop words',
      },
      {
        query: 'the AND of',
        status: 'stop-words-only' as const,
        message: 'Query contains only stop words',
      },
      {
        query: 'NOT in',
        status: 'stop-words-only' as const,
        message: 'Query contains only stop words',
      },
    ])('should return $status status for $query instead of throwing', ({ query, status, message }) => {
      const engine = new SearchEngine({ clock: () => 0 });
      engine.indexDocuments(README_CORPUS);

      expect(engine.search(query)).toStrictEqual({
        query,
        status,
        message,
        totalHits: 0,
        hits: [],
        durationMs: 0,
      });
    });

    test.each(['people ""', '"" people', 'people "!!!"', 'people !!!', '"кіт" people'])(
      'should search %j exactly like people because a word or phrase without tokens is ignored',
      (query) => {
        const engine = new SearchEngine({ clock: () => 0 });
        engine.indexDocuments(README_CORPUS);

        expect(engine.search(query)).toStrictEqual({ ...engine.search('people'), query });
      },
    );

    test('should ignore stop words mixed with positive terms in matches', () => {
      const engine = new SearchEngine();
      engine.indexDocuments(README_CORPUS);

      const result = engine.search('the AND people');
      expect(result.status).toBe('ok');
      expect(result.totalHits).toBe(3);
      expect(result.hits[0]!.matches).toStrictEqual([
        { term: 'people', indexedTerm: 'peopl', positions: [2, 5, 8] },
      ]);
    });

    test('should exclude negated phrase terms from hit matches', () => {
      const engine = new SearchEngine();
      engine.indexDocuments(README_CORPUS);

      const result = engine.search('people AND NOT "warm soup"');
      expect(result.status).toBe('ok');
      expect(result.hits.map((h) => h.source)).toStrictEqual([
        './docs/doc003.txt',
        './docs/doc004.txt',
      ]);
      expect(result.hits[0]!.matches).toStrictEqual([
        { term: 'people', indexedTerm: 'peopl', positions: [2, 5, 8] },
      ]);
    });

    test('should omit stop words inside positive phrases from hit matches while preserving positions', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'match.txt', rawText: 'a brown pillow' }]);

      const result = engine.search('"a brown pillow"');
      expect(result.status).toBe('ok');
      expect(result.hits[0]!.matches).toStrictEqual([
        { term: 'brown', indexedTerm: 'brown', positions: [2] },
        { term: 'pillow', indexedTerm: 'pillow', positions: [3] },
      ]);
    });

    test('should find a word typed with U+212A KELVIN SIGN, which lower-cases to "k" in documents and queries alike', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'kelvin.txt', rawText: 'kelvin scale' }]);

      expect(engine.search('\u212Aelvin').hits.map((hit) => hit.source)).toStrictEqual([
        'kelvin.txt',
      ]);
    });

    test('should find a document indexed with U+0130 using a U+0130 query', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'ik.txt', rawText: '\u0130k' }]);

      expect(engine.search('\u0130').hits.map((hit) => hit.source)).toStrictEqual(['ik.txt']);
    });

    test('should treat a hyphenated query word as a phrase rather than an unordered AND', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'a.txt', rawText: 'send e-mail' },
        { source: 'b.txt', rawText: 'mail from e' },
      ]);

      expect(engine.search('e-mail').hits.map((hit) => hit.source)).toStrictEqual(['a.txt']);
    });

    test.each(['\u212Aelvin', '\u0130k', 'e-mail', 'state-of-the-art', 'Cat', 'z9'])(
      'should return the same sources for word %j and its quoted phrase form',
      (word) => {
        const engine = new SearchEngine();
        engine.indexDocuments([
          { source: '1.txt', rawText: 'kelvin scale' },
          { source: '2.txt', rawText: '\u0130k city' },
          { source: '3.txt', rawText: 'send e-mail today' },
          { source: '4.txt', rawText: 'mail from e' },
          { source: '5.txt', rawText: 'state of the art design' },
          { source: '6.txt', rawText: 'art of state' },
          { source: '7.txt', rawText: 'Cat z9' },
        ]);

        const wordSources = engine.search(word).hits.map((hit) => hit.source);
        const phraseSources = engine.search(`"${word}"`).hits.map((hit) => hit.source);

        expect(wordSources).toStrictEqual(phraseSources);
      },
    );

    test('should return empty hits for missing terms without throwing', () => {
      const engine = new SearchEngine();
      engine.indexDocuments(README_CORPUS);

      const result = engine.search('nonexistentterm');
      expect(result.status).toBe('ok');
      expect(result.totalHits).toBe(0);
      expect(result.hits).toStrictEqual([]);
    });

    test('should index and search Object.prototype property names without dictionary collisions', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'proto.txt', rawText: 'constructor __proto__ toString valueOf hasOwnProperty' },
        { source: 'plain.txt', rawText: 'ordinary document' },
      ]);

      const result = engine.search('constructor toString valueOf hasOwnProperty');
      expect(result.status).toBe('ok');
      expect(result.hits.map((h) => h.source)).toStrictEqual(['proto.txt']);
      expect(result.hits[0]!.matches.map((m) => m.term)).toStrictEqual([
        'constructor',
        'tostring',
        'valueof',
        'hasownproperty',
      ]);
    });
  });

  describe('fuzzy search (~)', () => {
    test('should use exact match without fuzzy fallback when the term exists in the index', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'cat.txt', rawText: 'cat' },
        { source: 'cut.txt', rawText: 'cut' },
        { source: 'mat.txt', rawText: 'mat' },
      ]);

      const result = engine.search('cat~');
      expect(result.status).toBe('ok');
      if (result.status !== 'ok') throw new Error('Expected ok');

      expect(result.fuzzyExpansions).toStrictEqual([]);
      expect(result.totalHits).toBe(1);
      expect(result.hits[0]!.source).toBe('cat.txt');
      expect(result.hits[0]!.matches).toStrictEqual([
        { term: 'cat', indexedTerm: 'cat', positions: [1] },
      ]);
    });

    test('should fall back to fuzzy matches within distance 2 when the term is missing', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'cat.txt', rawText: 'cat' },
        { source: 'mat.txt', rawText: 'mat' },
        { source: 'dog.txt', rawText: 'dog' },
      ]);

      const result = engine.search('catt~');
      expect(result.status).toBe('ok');
      if (result.status !== 'ok') throw new Error('Expected ok');

      expect(result.fuzzyExpansions).toStrictEqual([{ term: 'catt', matches: ['cat', 'mat'] }]);
      expect(result.totalHits).toBe(2);
      expect(result.hits.map((h) => h.source).sort()).toStrictEqual(['cat.txt', 'mat.txt']);
      const bySource = new Map(result.hits.map((h) => [h.source, h]));
      expect(bySource.get('cat.txt')!.matches).toStrictEqual([
        { term: 'cat', indexedTerm: 'cat', positions: [1] },
      ]);
      expect(bySource.get('mat.txt')!.matches).toStrictEqual([
        { term: 'mat', indexedTerm: 'mat', positions: [1] },
      ]);
    });

    test('should return empty hits and no expansions when nothing is within distance 2', () => {
      const engine = new SearchEngine();
      engine.indexDocuments(README_CORPUS);

      const result = engine.search('zzzzzz~');
      expect(result.status).toBe('ok');
      if (result.status !== 'ok') throw new Error('Expected ok');

      expect(result.fuzzyExpansions).toStrictEqual([]);
      expect(result.totalHits).toBe(0);
      expect(result.hits).toStrictEqual([]);
    });

    test('should return zero hits for phone~ AND number when number is absent from the index', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'phone.txt', rawText: 'phone call' },
        { source: 'other.txt', rawText: 'warm soup' },
      ]);

      const result = engine.search('phon~ AND number');
      expect(result.status).toBe('ok');
      expect(result.totalHits).toBe(0);
      expect(result.hits).toStrictEqual([]);
    });

    test('should return stop-words-only when ~ is applied to a stop word', () => {
      const engine = new SearchEngine({ clock: () => 0 });
      engine.indexDocuments(README_CORPUS);

      expect(engine.search('the~')).toStrictEqual({
        query: 'the~',
        status: 'stop-words-only',
        message: 'Query contains only stop words',
        totalHits: 0,
        hits: [],
        durationMs: 0,
      });
    });

    test('should support negated fuzzy terms and complex boolean/phrase combinations', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'doc1.txt', rawText: 'people love brown pillow' },
        { source: 'doc2.txt', rawText: 'human kindness' },
        { source: 'doc3.txt', rawText: 'people gather' },
        { source: 'doc4.txt', rawText: 'warm soup' },
      ]);

      const negated = engine.search('human~ OR NOT catt~');
      expect(negated.status).toBe('ok');

      const complex = engine.search('(people OR humann~) AND NOT "brown pillow"');
      expect(complex.status).toBe('ok');
      if (complex.status !== 'ok') throw new Error('Expected ok');

      expect(complex.fuzzyExpansions).toStrictEqual([{ term: 'humann', matches: ['human'] }]);
      expect(complex.hits.map((h) => h.source).sort()).toStrictEqual(['doc2.txt', 'doc3.txt']);
    });

    test('should exclude documents matching fuzzy-expanded negated terms', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([
        { source: 'cat-dog.txt', rawText: 'cat dog' },
        { source: 'mat-dog.txt', rawText: 'mat dog' },
        { source: 'dog.txt', rawText: 'dog alone' },
      ]);

      const result = engine.search('dog AND NOT catt~');
      expect(result.status).toBe('ok');
      if (result.status !== 'ok') throw new Error('Expected ok');

      expect(result.hits.map((h) => h.source)).toStrictEqual(['dog.txt']);
    });
  });

  describe('index size in stats', () => {
    test('should report the size of the serialized index for an empty collection', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([]);

      expect(engine.stats()).toStrictEqual({
        documentCount: 0,
        termCount: 0,
        indexSizeBytes: 10,
        segmentCount: 0,
        deletedCount: 0,
      });
    });

    test('should report the exact serialized size for a small collection', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'a.txt', rawText: 'dog and cat' }]);

      expect(engine.stats()).toStrictEqual({
        documentCount: 1,
        termCount: 2,
        indexSizeBytes: 36,
        segmentCount: 1,
        deletedCount: 0,
      });
    });

    test('should report the same size as the file written by save', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const engine = new SearchEngine();
        engine.indexDocuments(README_CORPUS);

        const saved = await engine.save(filePath);

        expect(engine.stats().indexSizeBytes).toBe((await stat(filePath)).size);
        expect(saved.byteLength).toBe(engine.stats().indexSizeBytes);
      } finally {
        await temp.cleanup();
      }
    });

    test('should grow with the collection and be recomputed after re-indexing', () => {
      const engine = new SearchEngine();
      engine.indexDocuments(README_CORPUS.slice(0, 1));
      const small = engine.stats().indexSizeBytes;

      engine.indexDocuments(README_CORPUS);
      const large = engine.stats().indexSizeBytes;

      expect(large).toBeGreaterThan(small);
      expect(engine.stats().indexSizeBytes).toBe(large);
    });

    test('should be smaller than the raw text for a repetitive collection thanks to compression', () => {
      const rawText = Array.from({ length: 2000 }, (_, i) => (i % 2 === 0 ? 'people' : 'soup')).join(' ');
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'big.txt', rawText }]);

      expect(engine.stats().indexSizeBytes).toBeLessThan(Buffer.byteLength(rawText, 'utf8') / 3);
    });
  });

  describe('save and load', () => {
    const QUERIES = [
      'people',
      'soup',
      'people AND NOT soup',
      'warm OR stories',
      '"warm soup"',
      '(people OR soup) AND NOT lunch',
      'peple~',
      'unicorn',
      'the',
      '',
    ] as const;

    const withoutDuration = (result: SearchResult): Omit<SearchResult, 'durationMs'> => {
      const { durationMs: _durationMs, ...rest } = result;
      return rest;
    };

    test('should restore an index that gives identical stats and search results', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const original = new SearchEngine();
        original.indexDocuments(README_CORPUS);
        await original.save(filePath);

        const restored = new SearchEngine();
        expect(restored.isIndexed).toBe(false);
        await restored.load(filePath);

        expect(restored.isIndexed).toBe(true);
        expect(restored.stats()).toStrictEqual(original.stats());
        for (const query of QUERIES) {
          expect(withoutDuration(restored.search(query))).toStrictEqual(
            withoutDuration(original.search(query)),
          );
        }
      } finally {
        await temp.cleanup();
      }
    });

    test('should keep BM25 ranking order and scores across save and load', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'ranking.bin');
        const original = new SearchEngine();
        original.indexDocuments(RANKING_CORPUS);
        await original.save(filePath);

        const restored = new SearchEngine();
        await restored.load(filePath);

        const expected = original.search('cat', { topK: 15 }).hits;
        const actual = restored.search('cat', { topK: 15 }).hits;
        expect(actual.map((h) => [h.rank, h.source, h.score])).toStrictEqual(
          expected.map((h) => [h.rank, h.source, h.score]),
        );
        expect(actual[0]!.source).toBe('doc15.txt');
      } finally {
        await temp.cleanup();
      }
    });

    test('should return the save summary with byte length and measured duration', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const times = [0, 1, 10, 14.5];
        let call = 0;
        const engine = new SearchEngine({ clock: () => times[call++]! });
        engine.indexDocuments(README_CORPUS);

        const result = await engine.save(filePath);

        expect(result).toStrictEqual({
          byteLength: (await stat(filePath)).size,
          durationMs: 4.5,
        });
      } finally {
        await temp.cleanup();
      }
    });

    test('should return the load summary with counts, byte length, and measured duration', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const source = new SearchEngine();
        source.indexDocuments(README_CORPUS);
        await source.save(filePath);

        const times = [100, 102.25];
        let call = 0;
        const engine = new SearchEngine({ clock: () => times[call++]! });
        const result = await engine.load(filePath);

        expect(result).toStrictEqual({
          documentCount: 4,
          termCount: source.stats().termCount,
          byteLength: (await stat(filePath)).size,
          durationMs: 2.25,
        });
      } finally {
        await temp.cleanup();
      }
    });

    test('should replace the current index completely on load', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'old.bin');
        const engine = new SearchEngine();
        engine.indexDocuments([{ source: 'old.txt', rawText: 'ancient mammoth fossil' }]);
        await engine.save(filePath);

        engine.indexDocuments([{ source: 'new.txt', rawText: 'modern rocket science' }]);
        expect(engine.search('rocket').totalHits).toBe(1);

        await engine.load(filePath);

        expect(engine.stats().documentCount).toBe(1);
        expect(engine.search('rocket').totalHits).toBe(0);
        expect(engine.search('mammoth').hits.map((hit) => hit.source)).toStrictEqual(['old.txt']);
      } finally {
        await temp.cleanup();
      }
    });

    test('should not change the engine state when saving', async () => {
      const temp = await createTempCorpus({});
      try {
        const engine = new SearchEngine({ clock: () => 0 });
        engine.indexDocuments(README_CORPUS);
        const statsBefore = engine.stats();
        const resultBefore = engine.search('people');

        await engine.save(join(temp.dirPath, 'docs.bin'));

        expect(engine.stats()).toStrictEqual(statsBefore);
        expect(engine.search('people')).toStrictEqual(resultBefore);
      } finally {
        await temp.cleanup();
      }
    });

    test('should write byte-identical files for the same collection, also after a load', async () => {
      const temp = await createTempCorpus({});
      try {
        const first = join(temp.dirPath, 'first.bin');
        const second = join(temp.dirPath, 'second.bin');
        const third = join(temp.dirPath, 'third.bin');

        const engineA = new SearchEngine();
        engineA.indexDocuments(README_CORPUS);
        await engineA.save(first);

        const engineB = new SearchEngine();
        engineB.indexDocuments([...README_CORPUS].reverse());
        await engineB.save(second);

        const engineC = new SearchEngine();
        await engineC.load(first);
        await engineC.save(third);

        const firstBytes = await readFile(first);
        expect(await readFile(second)).toStrictEqual(firstBytes);
        expect(await readFile(third)).toStrictEqual(firstBytes);
      } finally {
        await temp.cleanup();
      }
    });

    test('should start the file with the "MLIX" magic number', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const engine = new SearchEngine();
        engine.indexDocuments(README_CORPUS);
        await engine.save(filePath);

        expect((await readFile(filePath)).subarray(0, 4).toString('latin1')).toBe('MLIX');
      } finally {
        await temp.cleanup();
      }
    });

    test('should overwrite an existing file without leaving temporary files behind', async () => {
      const temp = await createTempCorpus({ 'docs.bin': 'previous content that is not an index' });
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const engine = new SearchEngine();
        engine.indexDocuments(README_CORPUS);

        await engine.save(filePath);
        await engine.save(filePath);

        expect(await readdir(temp.dirPath)).toStrictEqual(['docs.bin']);
        const restored = new SearchEngine();
        await restored.load(filePath);
        expect(restored.stats()).toStrictEqual(engine.stats());
      } finally {
        await temp.cleanup();
      }
    });

    test('should save and load an empty collection', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'empty.bin');
        const engine = new SearchEngine();
        engine.indexDocuments([]);
        await engine.save(filePath);

        const restored = new SearchEngine();
        const result = await restored.load(filePath);

        expect(result.documentCount).toBe(0);
        expect(result.byteLength).toBe(10);
        expect(restored.search('cat').totalHits).toBe(0);
      } finally {
        await temp.cleanup();
      }
    });

    test('should keep sources with non-ASCII characters and document ids across save and load', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'unicode.bin');
        const engine = new SearchEngine();
        engine.indexDocuments([
          { source: './документи/b.txt', rawText: 'people' },
          { source: './docs/😀.txt', rawText: 'people soup' },
        ]);
        await engine.save(filePath);

        const restored = new SearchEngine();
        await restored.load(filePath);

        expect(
          restored.search('people').hits.map((h) => ({ docId: h.docId, source: h.source })),
        ).toStrictEqual(
          engine.search('people').hits.map((h) => ({ docId: h.docId, source: h.source })),
        );
      } finally {
        await temp.cleanup();
      }
    });

    test('should apply the loading engine BM25 options because the file stores only the index', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const defaultEngine = new SearchEngine();
        defaultEngine.indexDocuments(README_CORPUS);
        await defaultEngine.save(filePath);

        const tunedEngine = new SearchEngine({ bm25: { k1: 0.5, b: 0 } });
        await tunedEngine.load(filePath);
        const tunedReference = new SearchEngine({ bm25: { k1: 0.5, b: 0 } });
        tunedReference.indexDocuments(README_CORPUS);

        expect(tunedEngine.search('people').hits).toStrictEqual(tunedReference.search('people').hits);
      } finally {
        await temp.cleanup();
      }
    });

    test.skipIf(!canUseRelativeTmpPath)('should accept a relative file path', async () => {
      const temp = await createTempCorpus({});
      try {
        const relativePath = relative(process.cwd(), join(temp.dirPath, 'relative.bin'));
        const engine = new SearchEngine();
        engine.indexDocuments(README_CORPUS);

        await engine.save(relativePath);
        const restored = new SearchEngine();
        await restored.load(relativePath);

        expect(restored.stats()).toStrictEqual(engine.stats());
        expect(relativePath.split(sep)[0]).not.toBe('');
      } finally {
        await temp.cleanup();
      }
    });
  });
});
