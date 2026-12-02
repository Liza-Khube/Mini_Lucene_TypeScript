import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  DuplicateSourceError,
  IndexDirectoryError,
  IndexNotInitializedError,
  ParseError,
  SearchEngine,
} from '../../../../src/application/search-engine/public-api.js';
import { INVALID_TOP_K_CASES, README_CORPUS, createTempCorpus } from './fixtures.js';

describe('Application SearchEngine Errors', () => {
  describe(IndexNotInitializedError.name, () => {
    test('should be an Error subclass with expected name and message', () => {
      const error = new IndexNotInitializedError();

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(IndexNotInitializedError);
      expect(error.name).toBe('IndexNotInitializedError');
      expect(error.message).toBe(
        'Index is not initialized. Index a directory or document collection first.',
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
          'Index is not initialized. Index a directory or document collection first.',
        );
        expect(() => engine.stats()).toThrow(
          'Index is not initialized. Index a directory or document collection first.',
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

        expect(engine.stats()).toStrictEqual({ documentCount: 1, termCount: 2 });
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
        expectedMessage: 'k1 must be a non-negative finite number, got -1',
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

      expect(engine.stats()).toStrictEqual({ documentCount: 1, termCount: 2 });
      expect(engine.search('persistent').hits.map((hit) => hit.source)).toStrictEqual(['keep.txt']);
    });
  });
});
