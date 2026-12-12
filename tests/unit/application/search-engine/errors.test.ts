import { readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  CorruptedIndexError,
  DuplicateSourceError,
  IndexDirectoryError,
  IndexFileError,
  IndexNotInitializedError,
  ParseError,
  SearchEngine,
} from '../../../../src/application/search-engine/public-api.js';
import { rawBody, rawIndexBytes, varint, withEnvelope } from '../../infrastructure/serialization/fixtures.js';
import { INVALID_TOP_K_CASES, README_CORPUS, createTempCorpus } from './fixtures.js';

describe('Application SearchEngine Errors', () => {
  describe(IndexNotInitializedError.name, () => {
    test('should be an Error subclass with expected name and message', () => {
      const error = new IndexNotInitializedError();

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(IndexNotInitializedError);
      expect(error.name).toBe('IndexNotInitializedError');
      expect(error.message).toBe(
        'Index is not initialized. Index a directory or document collection, or load an index file first.',
      );
    });

    test('should be thrown by search and stats before any indexing occurs', () => {
      const engine = new SearchEngine();

      expect(() => engine.search('people')).toThrow(IndexNotInitializedError);
      expect(() => engine.stats()).toThrow(IndexNotInitializedError);
    });

    test('should keep the engine uninitialized if the initial index() call fails', async () => {
      const temp = await createTempCorpus({});
      try {
        const missingDir = join(temp.dirPath, 'does-not-exist');
        const engine = new SearchEngine();

        await expect(engine.index(missingDir)).rejects.toThrow(IndexDirectoryError);

        expect(engine.isIndexed).toBe(false);
        expect(() => engine.search('cat')).toThrow(
          'Index is not initialized. Index a directory or document collection, or load an index file first.',
        );
        expect(() => engine.stats()).toThrow(
          'Index is not initialized. Index a directory or document collection, or load an index file first.',
        );
      } finally {
        await temp.cleanup();
      }
    });
  });

  describe(IndexDirectoryError.name, () => {
    test('should be an Error subclass that stores directoryPath and optional cause', () => {
      const cause = new Error('ENOENT');
      const error = new IndexDirectoryError('./missing', 'Directory does not exist', { cause });

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(IndexDirectoryError);
      expect(error.name).toBe('IndexDirectoryError');
      expect(error.directoryPath).toBe('./missing');
      expect(error.message).toBe('Directory does not exist');
      expect(error.cause).toBe(cause);
    });

    test.each(['', '   ', '\t\n'])(
      'should throw IndexDirectoryError for empty directory path %j',
      async (emptyPath) => {
        const engine = new SearchEngine();

        await expect(engine.index(emptyPath)).rejects.toThrow(IndexDirectoryError);
        await expect(engine.index(emptyPath)).rejects.toThrow('Directory path must not be empty');
      },
    );

    test('should throw IndexDirectoryError when directory does not exist', async () => {
      const temp = await createTempCorpus({});
      try {
        const missingDir = join(temp.dirPath, 'does-not-exist');
        const engine = new SearchEngine();

        let caught: unknown;
        try {
          await engine.index(missingDir);
        } catch (error: unknown) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(IndexDirectoryError);
        expect(caught).toMatchObject({ directoryPath: missingDir });
        expect(caught).toHaveProperty('cause');
      } finally {
        await temp.cleanup();
      }
    });

    test('should throw IndexDirectoryError when given a regular file path instead of a directory', async () => {
      const temp = await createTempCorpus({ 'doc.txt': 'hello world' });
      try {
        const filePath = join(temp.dirPath, 'doc.txt');
        const engine = new SearchEngine();

        let caught: unknown;
        try {
          await engine.index(filePath);
        } catch (error: unknown) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(IndexDirectoryError);
        expect(caught).toMatchObject({ directoryPath: filePath });
      } finally {
        await temp.cleanup();
      }
    });

    test('should preserve previous index atomically if directory indexing fails', async () => {
      const corpus = await createTempCorpus({ 'file.txt': 'kept document' });
      try {
        const engine = new SearchEngine();
        await engine.index(corpus.dirPath);

        await expect(engine.index(`${corpus.dirPath}-missing`)).rejects.toThrow(
          IndexDirectoryError,
        );

        expect(engine.stats()).toStrictEqual({
          documentCount: 1,
          termCount: 2,
          indexSizeBytes: expect.any(Number),
          segmentCount: 1,
          deletedCount: 0,
        });
        expect(engine.search('kept').hits.map((hit) => hit.source)).toStrictEqual([
          join(corpus.dirPath, 'file.txt'),
        ]);
      } finally {
        await corpus.cleanup();
      }
    });

    test('should wrap non-ENOENT path errors into IndexDirectoryError with cause', async () => {
      const invalidPath = 'invalid\0path';
      const engine = new SearchEngine();

      let caught: unknown;
      try {
        await engine.index(invalidPath);
      } catch (error: unknown) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(IndexDirectoryError);
      expect(caught).toMatchObject({ directoryPath: invalidPath });
      expect(caught).toHaveProperty('cause');
    });

    test('should wrap non-ENOENT symlink stat errors such as ELOOP into IndexDirectoryError', async () => {
      const corpus = await createTempCorpus({});
      try {
        const linkA = join(corpus.dirPath, 'a');
        const linkB = join(corpus.dirPath, 'b');
        await symlink(linkB, linkA, 'junction');
        await symlink(linkA, linkB, 'junction');

        const engine = new SearchEngine();
        let caught: unknown;
        try {
          await engine.index(corpus.dirPath);
        } catch (error: unknown) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(IndexDirectoryError);
        expect(caught).toMatchObject({ directoryPath: corpus.dirPath });
        expect(caught).toHaveProperty('cause');
      } finally {
        await corpus.cleanup();
      }
    });
  });

  describe(IndexFileError.name, () => {
    const catchAsync = async (promise: Promise<unknown>): Promise<unknown> => {
      try {
        await promise;
      } catch (error: unknown) {
        return error;
      }
      throw new Error('Expected promise to reject');
    };

    test('should be an Error subclass that stores filePath and optional cause', () => {
      const cause = new Error('ENOENT');
      const error = new IndexFileError('./docs.bin', 'Index file "./docs.bin" does not exist', {
        cause,
      });

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(IndexFileError);
      expect(error.name).toBe('IndexFileError');
      expect(error.filePath).toBe('./docs.bin');
      expect(error.message).toBe('Index file "./docs.bin" does not exist');
      expect(error.cause).toBe(cause);
    });

    test('should throw IndexNotInitializedError from save before any indexing and create no file', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const engine = new SearchEngine();

        await expect(engine.save(filePath)).rejects.toThrow(IndexNotInitializedError);
        expect(await readdir(temp.dirPath)).toStrictEqual([]);
      } finally {
        await temp.cleanup();
      }
    });

    test.each(['', '   ', '\t\n'])('should reject the empty file path %j for save and load', async (emptyPath) => {
      const engine = new SearchEngine();
      engine.indexDocuments(README_CORPUS);

      for (const action of [() => engine.save(emptyPath), () => engine.load(emptyPath)]) {
        const error = await catchAsync(action());
        expect(error).toBeInstanceOf(IndexFileError);
        expect(error).toMatchObject({
          filePath: emptyPath,
          message: 'Index file path must not be empty',
        });
      }
    });

    test('should throw IndexFileError when the file to load does not exist and stay uninitialized', async () => {
      const temp = await createTempCorpus({});
      try {
        const missingFile = join(temp.dirPath, 'missing.bin');
        const engine = new SearchEngine();

        const error = await catchAsync(engine.load(missingFile));

        expect(error).toBeInstanceOf(IndexFileError);
        expect(error).toMatchObject({
          filePath: missingFile,
          message: `Index file "${missingFile}" does not exist`,
        });
        expect(error).toHaveProperty('cause');
        expect(engine.isIndexed).toBe(false);
        expect(() => engine.stats()).toThrow(IndexNotInitializedError);
      } finally {
        await temp.cleanup();
      }
    });

    test('should throw IndexFileError when the path to load is a directory', async () => {
      const temp = await createTempCorpus({});
      try {
        const engine = new SearchEngine();

        const error = await catchAsync(engine.load(temp.dirPath));

        expect(error).toBeInstanceOf(IndexFileError);
        expect(error).toMatchObject({
          message: `Path "${temp.dirPath}" is a directory, not an index file`,
        });
      } finally {
        await temp.cleanup();
      }
    });

    test.each([
      {
        name: 'a plain text file',
        content: Buffer.from('people eat warm soup', 'utf8'),
        detail: 'Corrupted index data: not a Mini-Lucene index file (bad magic number)',
      },
      {
        name: 'an empty file',
        content: Buffer.alloc(0),
        detail: 'Corrupted index data: file is too short (0 bytes)',
      },
    ])('should wrap CorruptedIndexError into IndexFileError when loading $name', async ({ content, detail }) => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'not-an-index.bin');
        await writeFile(filePath, content);
        const engine = new SearchEngine();

        const error = await catchAsync(engine.load(filePath));

        expect(error).toBeInstanceOf(IndexFileError);
        expect(error).toMatchObject({
          filePath,
          message: `Cannot load index file "${filePath}": ${detail}`,
          cause: expect.any(CorruptedIndexError),
        });
        expect(engine.isIndexed).toBe(false);
      } finally {
        await temp.cleanup();
      }
    });

    test('should reject a damaged index file and preserve the previous index atomically', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const engine = new SearchEngine();
        engine.indexDocuments(README_CORPUS);
        await engine.save(filePath);
        const statsBefore = engine.stats();

        const bytes = await readFile(filePath);
        bytes[bytes.length >> 1] = bytes[bytes.length >> 1]! ^ 0xff;
        await writeFile(filePath, bytes);

        engine.indexDocuments([{ source: 'keep.txt', rawText: 'persistent knowledge' }]);
        const error = await catchAsync(engine.load(filePath));

        expect(error).toBeInstanceOf(IndexFileError);
        expect(error).toMatchObject({
          message: `Cannot load index file "${filePath}": Corrupted index data: checksum mismatch`,
          cause: expect.any(CorruptedIndexError),
        });
        expect(engine.stats().documentCount).toBe(1);
        expect(engine.stats()).not.toStrictEqual(statsBefore);
        expect(engine.search('persistent').hits.map((hit) => hit.source)).toStrictEqual(['keep.txt']);
      } finally {
        await temp.cleanup();
      }
    });

    test('should reject a truncated index file', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'docs.bin');
        const engine = new SearchEngine();
        engine.indexDocuments(README_CORPUS);
        await engine.save(filePath);
        const bytes = await readFile(filePath);
        await writeFile(filePath, bytes.subarray(0, bytes.length - 1));

        const error = await catchAsync(new SearchEngine().load(filePath));

        expect(error).toBeInstanceOf(IndexFileError);
        expect(error).toMatchObject({ cause: expect.any(CorruptedIndexError) });
      } finally {
        await temp.cleanup();
      }
    });

    test.each([
      { name: 'an empty term', term: '' },
      { name: 'an uppercase term', term: 'CAT' },
      { name: 'a term with a space', term: 'two words' },
      { name: 'a term with a letter outside a-z', term: 'café' },
    ])(
      'should reject an index file with a valid checksum and $name that the analyzer never produces',
      async ({ term }) => {
        const temp = await createTempCorpus({});
        try {
          const filePath = join(temp.dirPath, 'odd-term.bin');
          await writeFile(
            filePath,
            rawIndexBytes({
              documents: [{ source: 'a.txt', length: 1 }],
              terms: [{ term, docIdGaps: [0], postings: [{ positionGaps: [1] }] }],
            }),
          );
          const engine = new SearchEngine({ clock: () => 0 });
          engine.indexDocuments(README_CORPUS);
          const statsBefore = engine.stats();
          const searchBefore = engine.search('people');

          const error = await catchAsync(engine.load(filePath));

          expect(error).toBeInstanceOf(IndexFileError);
          expect(error).toMatchObject({
            filePath,
            message: `Cannot load index file "${filePath}": Corrupted index data: term "${term}" cannot be produced by the text analyzer`,
            cause: expect.any(CorruptedIndexError),
          });
          expect(engine.stats()).toStrictEqual(statsBefore);
          expect(engine.search('people')).toStrictEqual(searchBefore);
        } finally {
          await temp.cleanup();
        }
      },
    );

    test('should reject an odd term that only a deleted document of a version 2 file contains', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'odd-deleted-term.bin');
        const segment = rawBody({
          documents: [
            { source: 'a.txt', length: 1 },
            { source: 'b.txt', length: 1 },
          ],
          terms: [
            { term: '', docIdGaps: [1], postings: [{ positionGaps: [1] }] },
            { term: 'cat', docIdGaps: [0], postings: [{ positionGaps: [1] }] },
          ],
        });
        await writeFile(filePath, withEnvelope([...varint(1), ...segment, ...varint(1, 1)], 2));

        const error = await catchAsync(new SearchEngine().load(filePath));

        expect(error).toBeInstanceOf(IndexFileError);
        expect(error).toMatchObject({
          message: `Cannot load index file "${filePath}": Corrupted index data: term "" cannot be produced by the text analyzer`,
        });
      } finally {
        await temp.cleanup();
      }
    });

    test('should load a version 2 file with one deleted document when every term is a token', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'deleted-document.bin');
        const segment = rawBody({
          documents: [
            { source: 'a.txt', length: 1 },
            { source: 'b.txt', length: 1 },
          ],
          terms: [
            { term: 'cat', docIdGaps: [0], postings: [{ positionGaps: [1] }] },
            { term: 'dog', docIdGaps: [1], postings: [{ positionGaps: [1] }] },
          ],
        });
        await writeFile(filePath, withEnvelope([...varint(1), ...segment, ...varint(1, 1)], 2));
        const engine = new SearchEngine({ clock: () => 0 });

        await engine.load(filePath);

        expect(engine.stats()).toMatchObject({ documentCount: 1, deletedCount: 1 });
        expect(engine.search('cat').hits.map((hit) => hit.source)).toStrictEqual(['a.txt']);
      } finally {
        await temp.cleanup();
      }
    });

    test('should throw IndexFileError when saving into a directory that does not exist', async () => {
      const temp = await createTempCorpus({});
      try {
        const filePath = join(temp.dirPath, 'missing-dir', 'docs.bin');
        const engine = new SearchEngine();
        engine.indexDocuments(README_CORPUS);

        const error = await catchAsync(engine.save(filePath));

        expect(error).toBeInstanceOf(IndexFileError);
        expect(error).toMatchObject({
          filePath,
          message: `Directory for index file "${filePath}" does not exist`,
        });
        expect(error).toHaveProperty('cause');
        expect(await readdir(temp.dirPath)).toStrictEqual([]);
      } finally {
        await temp.cleanup();
      }
    });

    test('should throw IndexFileError when saving to a path that is a directory and leave it untouched', async () => {
      const temp = await createTempCorpus({ 'docs.bin/inner.txt': 'keep me' });
      try {
        const dirPath = join(temp.dirPath, 'docs.bin');
        const engine = new SearchEngine();
        engine.indexDocuments(README_CORPUS);

        const error = await catchAsync(engine.save(dirPath));

        expect(error).toBeInstanceOf(IndexFileError);
        expect(error).toMatchObject({
          filePath: dirPath,
          message: `Path "${dirPath}" is a directory, not an index file`,
        });
        expect(await readdir(temp.dirPath)).toStrictEqual(['docs.bin']);
        expect(await readFile(join(dirPath, 'inner.txt'), 'utf8')).toBe('keep me');
        expect(engine.stats().documentCount).toBe(README_CORPUS.length);
      } finally {
        await temp.cleanup();
      }
    });

    test('should wrap other file system errors into IndexFileError with cause', async () => {
      const invalidPath = 'invalid\0path.bin';
      const engine = new SearchEngine();
      engine.indexDocuments(README_CORPUS);

      for (const [action, message] of [
        [() => engine.save(invalidPath), /^Cannot write index file "invalid\0path\.bin": /],
        [() => engine.load(invalidPath), /^Cannot read index file "invalid\0path\.bin": /],
      ] as const) {
        const error = await catchAsync(action());
        expect(error).toBeInstanceOf(IndexFileError);
        expect(error).toMatchObject({ filePath: invalidPath, message: expect.stringMatching(message) });
        expect(error).toHaveProperty('cause');
      }
    });
  });

  describe(RangeError.name, () => {
    test.each(INVALID_TOP_K_CASES)(
      'should throw RangeError from constructor when defaultTopK is $name',
      ({ topK, expectedMessage }) => {
        let caught: unknown;
        try {
          new SearchEngine({ defaultTopK: topK });
        } catch (error: unknown) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(RangeError);
        expect(caught).toMatchObject({ message: expectedMessage });
      },
    );

    test.each([
      {
        name: 'invalid k1',
        options: { k1: -1 },
        expectedMessage: 'k1 must be a finite number between 0 and 1000000, got -1',
      },
      {
        name: 'k1 above the limit',
        options: { k1: Number.MAX_VALUE, b: 1 },
        expectedMessage:
          'k1 must be a finite number between 0 and 1000000, got 1.7976931348623157e+308',
      },
      {
        name: 'invalid b',
        options: { b: 2 },
        expectedMessage: 'b must be a finite number between 0 and 1, got 2',
      },
    ])(
      'should eagerly throw RangeError from constructor when bm25 has $name',
      ({ options, expectedMessage }) => {
        let caught: unknown;
        try {
          new SearchEngine({ bm25: options });
        } catch (error: unknown) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(RangeError);
        expect(caught).toMatchObject({ message: expectedMessage });
      },
    );

    test('should throw RangeError from search for invalid topK even on empty or stop-word queries', () => {
      const engine = new SearchEngine();
      engine.indexDocuments(README_CORPUS);

      for (const query of ['people', '', 'the']) {
        let caught: unknown;
        try {
          engine.search(query, { topK: -1 });
        } catch (error: unknown) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(RangeError);
        expect(caught).toMatchObject({ message: 'topK must be a non-negative integer, got -1' });
      }
    });

    test.each([
      { method: 'indexDocuments', source: '\uD800.txt' },
      { method: 'indexDocuments', source: 'note\uDC00.txt' },
      { method: 'addDocuments', source: '\uD800.txt' },
      { method: 'addDocuments', source: 'note\uDC00.txt' },
    ] as const)(
      'should throw RangeError from $method for a source with an unpaired surrogate and keep the previous index',
      ({ method, source }) => {
        const engine = new SearchEngine({ clock: () => 0 });
        engine.indexDocuments(README_CORPUS);
        const statsBefore = engine.stats();
        const searchBefore = engine.search('people');

        let caught: unknown;
        try {
          engine[method]([
            { source: 'fresh.txt', rawText: 'people' },
            { source, rawText: 'people' },
          ]);
        } catch (error: unknown) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(RangeError);
        expect(caught).toMatchObject({ message: `Document source "${source}" is not well-formed Unicode` });
        expect(engine.stats()).toStrictEqual(statsBefore);
        expect(engine.search('people')).toStrictEqual(searchBefore);
      },
    );

    test('should accept a source with a surrogate pair and report its size in stats', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: '😀.txt', rawText: 'people' }]);

      expect(engine.stats()).toMatchObject({ documentCount: 1, indexSizeBytes: expect.any(Number) });
      expect(engine.search('people').hits.map((hit) => hit.source)).toStrictEqual(['😀.txt']);
    });
  });

  describe('re-exported domain and data errors', () => {
    test('should propagate ParseError on invalid search query syntax', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'doc.txt', rawText: 'people and soup' }]);

      expect(() => engine.search('AND')).toThrow(ParseError);
    });

    test('should throw DuplicateSourceError and preserve the previous index atomically', () => {
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'keep.txt', rawText: 'persistent knowledge' }]);

      expect(() =>
        engine.indexDocuments([
          { source: 'dup.txt', rawText: 'first' },
          { source: 'dup.txt', rawText: 'second' },
        ]),
      ).toThrow(DuplicateSourceError);

      expect(engine.stats()).toStrictEqual({
        documentCount: 1,
        termCount: 2,
        indexSizeBytes: expect.any(Number),
        segmentCount: 1,
        deletedCount: 0,
      });
      expect(engine.search('persistent').hits.map((hit) => hit.source)).toStrictEqual(['keep.txt']);
    });
  });
});
