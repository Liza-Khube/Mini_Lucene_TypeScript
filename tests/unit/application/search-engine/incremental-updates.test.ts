import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  DuplicateSourceError,
  IndexDirectoryError,
  IndexNotInitializedError,
  SearchEngine,
  type IDocumentInput,
  type SearchResult,
} from '../../../../src/application/search-engine/public-api.js';
import { InvertedIndex } from '../../../../src/data/inverted-index/public-api.js';
import { TextAnalyzer } from '../../../../src/domain/text-analyzer/public-api.js';
import { serializeIndex } from '../../../../src/infrastructure/serialization/public-api.js';
import { README_CORPUS, createTempCorpus } from './fixtures.js';

const doc = (source: string, rawText: string): IDocumentInput => ({ source, rawText });

const withoutDuration = (result: SearchResult): Omit<SearchResult, 'durationMs'> => {
  const { durationMs: _durationMs, ...rest } = result;
  return rest;
};

const sourcesOf = (result: SearchResult): string[] => result.hits.map((hit) => hit.source);

const QUERIES = [
  'people',
  'soup',
  'people AND NOT soup',
  'warm OR stories',
  '"warm soup"',
  'NOT lunch',
  'peple~',
  'unicorn',
] as const;

const writeVersion1File = async (filePath: string): Promise<void> => {
  const analyzer = new TextAnalyzer();
  const index = new InvertedIndex();
  for (const { source, rawText } of README_CORPUS) {
    index.addDocument(source, analyzer.analyze(rawText));
  }
  await writeFile(filePath, serializeIndex(index));
};

const catchError = async (fn: () => unknown): Promise<unknown> => {
  try {
    await fn();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected function to throw');
};

const createEngine = (): SearchEngine => {
  const engine = new SearchEngine({ clock: () => 0 });
  engine.indexDocuments(README_CORPUS);
  return engine;
};

describe('Application SearchEngine incremental updates', () => {
  describe('before an index exists', () => {
    test.each([
      ['addDocuments', (engine: SearchEngine) => engine.addDocuments([doc('a.txt', 'cat')])],
      ['delete', (engine: SearchEngine) => engine.delete('a.txt')],
      ['merge', (engine: SearchEngine) => engine.merge()],
      ['add', (engine: SearchEngine) => engine.add('./docs')],
    ] as const)('should throw IndexNotInitializedError from %s', async (_name, action) => {
      const engine = new SearchEngine();

      expect(await catchError(() => action(engine))).toBeInstanceOf(IndexNotInitializedError);
      expect(engine.isIndexed).toBe(false);
    });
  });

  describe('stats', () => {
    test('should report one segment and no deleted documents after index', () => {
      const engine = createEngine();

      expect(engine.stats()).toMatchObject({ documentCount: 4, segmentCount: 1, deletedCount: 0 });
    });

    test('should report no segments for an empty collection', () => {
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
  });

  describe('addDocuments', () => {
    test('should append the batch, sorted by source, after the indexed documents', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([doc('b.txt', 'alpha'), doc('d.txt', 'alpha')]);

      engine.addDocuments([doc('c.txt', 'alpha'), doc('a.txt', 'alpha')]);

      expect(engine.search('alpha').hits.map((hit) => [hit.docId, hit.source])).toStrictEqual([
        [0, 'b.txt'],
        [1, 'd.txt'],
        [2, 'a.txt'],
        [3, 'c.txt'],
      ]);
    });

    test('should return the number of added documents and the new counts', () => {
      let now = 100;
      const engine = new SearchEngine({ clock: () => (now += 5) });
      engine.indexDocuments(README_CORPUS);

      expect(engine.addDocuments([doc('new.txt', 'brand new words')])).toStrictEqual({
        addedCount: 1,
        documentCount: 5,
        termCount: engine.stats().termCount,
        durationMs: 5,
      });
      expect(engine.stats()).toMatchObject({ documentCount: 5, segmentCount: 2, deletedCount: 0 });
    });

    test('should make the new documents searchable', () => {
      const engine = createEngine();

      engine.addDocuments([doc('./docs/doc005.txt', 'people love soup')]);

      expect(sourcesOf(engine.search('people AND soup')).sort()).toStrictEqual([
        './docs/doc001.txt',
        './docs/doc005.txt',
      ]);
    });

    test('should not create a segment for an empty batch', () => {
      const engine = createEngine();

      expect(engine.addDocuments([])).toMatchObject({ addedCount: 0, documentCount: 4 });
      expect(engine.stats().segmentCount).toBe(1);
    });

    test('should not change the caller array', () => {
      const engine = createEngine();
      const input = Object.freeze([doc('z.txt', 'zeta'), doc('y.txt', 'yeti')]);

      engine.addDocuments(input);

      expect(input.map((d) => d.source)).toStrictEqual(['z.txt', 'y.txt']);
    });

    test('should reject a source that is already indexed and keep the index unchanged', async () => {
      const engine = createEngine();
      const before = engine.stats();
      const searchBefore = withoutDuration(engine.search('people'));

      const error = await catchError(() =>
        engine.addDocuments([doc('new.txt', 'people'), doc('./docs/doc003.txt', 'people')]),
      );

      expect(error).toBeInstanceOf(DuplicateSourceError);
      expect(error).toMatchObject({ message: 'Document source "./docs/doc003.txt" is already indexed' });
      expect(engine.stats()).toStrictEqual(before);
      expect(withoutDuration(engine.search('people'))).toStrictEqual(searchBefore);
    });

    test('should give the same results as indexing all documents at once', () => {
      const engine = new SearchEngine({ clock: () => 0 });
      engine.indexDocuments(README_CORPUS.slice(0, 2));
      engine.addDocuments(README_CORPUS.slice(2, 3));
      engine.addDocuments(README_CORPUS.slice(3));

      const fresh = createEngine();

      expect(engine.stats().segmentCount).toBe(3);
      for (const query of QUERIES) {
        expect(withoutDuration(engine.search(query))).toStrictEqual(withoutDuration(fresh.search(query)));
      }
    });

    test('should merge segments automatically with the configured merge policy', () => {
      const engine = new SearchEngine({ mergePolicy: { mergeFactor: 2 } });
      engine.indexDocuments([doc('a.txt', 'cat')]);

      engine.addDocuments([doc('b.txt', 'dog')]);

      expect(engine.stats()).toMatchObject({ documentCount: 2, segmentCount: 1 });
    });

    test('should reject an invalid merge policy in the constructor', () => {
      expect(() => new SearchEngine({ mergePolicy: { maxDeletedRatio: 2 } })).toThrow(
        new RangeError('maxDeletedRatio must be a number from 0 to 1, got 2'),
      );
    });
  });

  describe('delete', () => {
    test('should hide the deleted document from every query', () => {
      const engine = createEngine();

      expect(engine.delete('./docs/doc003.txt')).toBe(true);

      expect(sourcesOf(engine.search('people'))).toStrictEqual(['./docs/doc001.txt', './docs/doc004.txt']);
      expect(sourcesOf(engine.search('NOT soup'))).toStrictEqual(['./docs/doc004.txt']);
      expect(engine.stats()).toMatchObject({ documentCount: 3, segmentCount: 1, deletedCount: 1 });
    });

    test('should return false for an unknown source and keep the index unchanged', () => {
      const engine = createEngine();
      const before = engine.stats();

      expect(engine.delete('./docs/missing.txt')).toBe(false);
      expect(engine.delete('docs/doc003.txt')).toBe(false);

      expect(engine.stats()).toStrictEqual(before);
    });

    test('should score the remaining documents as if the deleted one had never been indexed', () => {
      const engine = createEngine();
      engine.delete('./docs/doc002.txt');

      const fresh = new SearchEngine({ clock: () => 0 });
      fresh.indexDocuments(README_CORPUS.filter((d) => d.source !== './docs/doc002.txt'));

      for (const query of QUERIES) {
        expect(withoutDuration(engine.search(query))).toStrictEqual(withoutDuration(fresh.search(query)));
      }
      expect(engine.stats().termCount).toBe(fresh.stats().termCount);
    });

    test('should forget a term that occurs only in deleted documents, also for fuzzy search', () => {
      const engine = createEngine();
      const termCount = engine.stats().termCount;

      engine.delete('./docs/doc002.txt');

      expect(engine.search('lunch').totalHits).toBe(0);
      expect(engine.search('lunc~')).toMatchObject({ fuzzyExpansions: [], totalHits: 0 });
      expect(engine.stats().termCount).toBe(termCount - 1);
    });

    test('should allow updating a document by deleting and adding it again', () => {
      const engine = createEngine();

      engine.delete('./docs/doc002.txt');
      engine.addDocuments([doc('./docs/doc002.txt', 'cold salad for dinner')]);

      expect(sourcesOf(engine.search('salad'))).toStrictEqual(['./docs/doc002.txt']);
      expect(engine.search('lunch').totalHits).toBe(0);
      expect(engine.search('salad').hits[0]!.docId).toBe(3);
    });

    test('should leave an empty index when every document is deleted', () => {
      const engine = createEngine();

      for (const { source } of README_CORPUS) {
        engine.delete(source);
      }

      expect(engine.stats()).toMatchObject({ documentCount: 0, termCount: 0, segmentCount: 0, deletedCount: 0 });
      expect(engine.search('NOT people').totalHits).toBe(0);
    });
  });

  describe('merge', () => {
    test('should merge all segments, remove tombstones and keep the search results', () => {
      const engine = createEngine();
      engine.addDocuments([doc('./docs/doc005.txt', 'people and soup again')]);
      engine.delete('./docs/doc001.txt');
      const before = QUERIES.map((query) => withoutDuration(engine.search(query)));

      expect(engine.merge()).toStrictEqual({
        segmentCount: 1,
        documentCount: 4,
        termCount: engine.stats().termCount,
        durationMs: 0,
      });

      expect(engine.stats()).toMatchObject({ segmentCount: 1, deletedCount: 0 });
      expect(QUERIES.map((query) => withoutDuration(engine.search(query)))).toStrictEqual(before);
    });

    test('should rewrite a single segment that has a deleted document', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([doc('a.txt', 'cat'), doc('b.txt', 'dog'), doc('c.txt', 'owl')]);
      engine.delete('a.txt');

      expect(engine.merge()).toMatchObject({ segmentCount: 1, documentCount: 2 });
    });
  });

  describe('index size', () => {
    test('should be recomputed after add, delete and merge', () => {
      const engine = createEngine();
      const sizes = [engine.stats().indexSizeBytes];

      engine.addDocuments([doc('./docs/doc005.txt', 'extra words here')]);
      sizes.push(engine.stats().indexSizeBytes);
      engine.delete('./docs/doc001.txt');
      sizes.push(engine.stats().indexSizeBytes);
      engine.merge();
      sizes.push(engine.stats().indexSizeBytes);

      expect(sizes[1]).toBeGreaterThan(sizes[0]!);
      expect(sizes[2]).toBeGreaterThan(sizes[1]!);
      expect(sizes[3]).toBeLessThan(sizes[2]!);
    });

    test('should not change after a failed add or an unknown delete', () => {
      const engine = createEngine();
      const size = engine.stats().indexSizeBytes;

      expect(() => engine.addDocuments([doc('./docs/doc001.txt', 'x')])).toThrow(DuplicateSourceError);
      engine.delete('missing.txt');

      expect(engine.stats().indexSizeBytes).toBe(size);
    });
  });

  describe('save and load with segments', () => {
    test('should restore segments, tombstones and search results', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const engine = createEngine();
        engine.addDocuments([doc('./docs/doc005.txt', 'people and soup again')]);
        engine.delete('./docs/doc003.txt');
        await engine.save(filePath);

        const restored = new SearchEngine({ clock: () => 0 });
        await restored.load(filePath);

        expect(restored.stats()).toStrictEqual(engine.stats());
        expect(restored.stats()).toMatchObject({ segmentCount: 2, deletedCount: 1 });
        for (const query of QUERIES) {
          expect(withoutDuration(restored.search(query))).toStrictEqual(withoutDuration(engine.search(query)));
        }
        expect(restored.delete('./docs/doc005.txt')).toBe(true);
      } finally {
        await temp.cleanup();
      }
    });

    test('should load a version 1 index file as one segment', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'old.bin');
        await writeVersion1File(filePath);

        const engine = new SearchEngine({ clock: () => 0 });
        await engine.load(filePath);

        expect(engine.stats()).toMatchObject({ documentCount: 4, segmentCount: 1, deletedCount: 0 });
        for (const query of QUERIES) {
          expect(withoutDuration(engine.search(query))).toStrictEqual(withoutDuration(createEngine().search(query)));
        }
      } finally {
        await temp.cleanup();
      }
    });

    test('should report in stats the size that save writes, not the size of a loaded version 1 file', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'old.bin');
        await writeVersion1File(filePath);
        const engine = new SearchEngine({ clock: () => 0 });
        const loaded = await engine.load(filePath);

        const reported = engine.stats().indexSizeBytes;
        const saved = await engine.save(join(temp.dirPath, 'new.bin'));

        expect(reported).toBe(saved.byteLength);
        expect(reported).not.toBe(loaded.byteLength);
        expect(engine.stats().indexSizeBytes).toBe(saved.byteLength);
      } finally {
        await temp.cleanup();
      }
    });

    test('should apply the merge policy of the loading engine to later changes', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const engine = createEngine();
        engine.addDocuments([doc('x.txt', 'cat')]);
        await engine.save(filePath);

        const restored = new SearchEngine({ mergePolicy: { mergeFactor: 2 } });
        await restored.load(filePath);
        expect(restored.stats().segmentCount).toBe(2);

        restored.addDocuments([doc('y.txt', 'dog')]);

        expect(restored.stats().segmentCount).toBe(2);
        expect(restored.stats().documentCount).toBe(6);
      } finally {
        await temp.cleanup();
      }
    });
  });

  describe('add from the file system', () => {
    test('should add every .txt file of a directory as one batch and report skipped files', async () => {
      const temp = await createTempCorpus({
        'b.txt': 'fresh bread',
        'a.txt': 'fresh milk',
        'notes.md': 'ignored',
      });
      try {
        const engine = createEngine();

        const result = await engine.add(temp.dirPath);

        expect(result).toMatchObject({
          addedCount: 2,
          documentCount: 6,
          skippedFiles: [
            {
              path: join(temp.dirPath, 'notes.md'),
              reason: 'Unsupported file format (only .txt files are supported)',
            },
          ],
        });
        expect(engine.search('fresh').hits.map((hit) => hit.docId)).toStrictEqual([4, 5]);
        expect(engine.search('fresh').hits[0]!.source.endsWith('a.txt')).toBe(true);
      } finally {
        await temp.cleanup();
      }
    });

    test('should add a single .txt file with the given path as its source', async () => {
      const temp = await createTempCorpus({ 'note.txt': 'fresh bread' });
      try {
        const engine = createEngine();
        const filePath = join(temp.dirPath, 'note.txt');

        expect(await engine.add(filePath)).toMatchObject({ addedCount: 1, skippedFiles: [] });

        expect(sourcesOf(engine.search('bread'))).toStrictEqual([filePath]);
      } finally {
        await temp.cleanup();
      }
    });

    test('should skip a single file that is not a .txt file', async () => {
      const temp = await createTempCorpus({ 'image.png': 'binary' });
      try {
        const engine = createEngine();
        const filePath = join(temp.dirPath, 'image.png');

        expect(await engine.add(filePath)).toMatchObject({
          addedCount: 0,
          documentCount: 4,
          skippedFiles: [{ path: filePath, reason: 'Unsupported file format (only .txt files are supported)' }],
        });
        expect(engine.stats().segmentCount).toBe(1);
      } finally {
        await temp.cleanup();
      }
    });

    test('should accept a .TXT extension in any case', async () => {
      const temp = await createTempCorpus({ 'NOTE.TXT': 'fresh bread' });
      try {
        const engine = createEngine();

        expect(await engine.add(join(temp.dirPath, 'NOTE.TXT'))).toMatchObject({ addedCount: 1 });
      } finally {
        await temp.cleanup();
      }
    });

    test.each([
      { name: 'an empty path', path: () => '  ', message: () => 'Path must not be empty' },
      {
        name: 'a missing path',
        path: () => join('missing-dir-for-add', 'nothing.txt'),
        message: () => `Path "${join('missing-dir-for-add', 'nothing.txt')}" does not exist`,
      },
    ])('should throw IndexDirectoryError for $name and keep the index', async ({ path, message }) => {
      const engine = createEngine();
      const before = engine.stats();

      const error = await catchError(() => engine.add(path()));

      expect(error).toBeInstanceOf(IndexDirectoryError);
      expect(error).toMatchObject({ message: message() });
      expect(engine.stats()).toStrictEqual(before);
    });

    test('should wrap a path error other than a missing path into IndexDirectoryError', async () => {
      const engine = createEngine();
      const path = 'bad\0path.txt';

      const error = await catchError(() => engine.add(path));

      expect(error).toBeInstanceOf(IndexDirectoryError);
      expect(error).toMatchObject({ message: expect.stringMatching(/^Failed to read "bad\0path\.txt": /) });
      expect(engine.stats().documentCount).toBe(4);
    });

    test('should reject a file whose source is already indexed', async () => {
      const temp = await createTempCorpus({ 'note.txt': 'fresh bread' });
      try {
        const engine = createEngine();
        const filePath = join(temp.dirPath, 'note.txt');
        await engine.add(filePath);

        expect(await catchError(() => engine.add(filePath))).toBeInstanceOf(DuplicateSourceError);
        expect(engine.stats().documentCount).toBe(5);
      } finally {
        await temp.cleanup();
      }
    });

    test('should start a new single-segment index when index is called again', async () => {
      const engine = createEngine();
      engine.addDocuments([doc('x.txt', 'cat')]);
      engine.delete('x.txt');

      engine.indexDocuments(README_CORPUS);

      expect(engine.stats()).toMatchObject({ documentCount: 4, segmentCount: 1, deletedCount: 0 });
    });
  });
});
