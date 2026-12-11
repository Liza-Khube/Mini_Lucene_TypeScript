import type { Dirent, PathLike, Stats } from 'node:fs';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, test, vi, type Mock } from 'vitest';
import {
  IndexDirectoryError,
  SearchEngine,
} from '../../../../src/application/search-engine/public-api.js';
import { createTempCorpus } from './fixtures.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(actual.readFile),
    readdir: vi.fn(actual.readdir),
    realpath: vi.fn(actual.realpath),
    stat: vi.fn(actual.stat),
  };
});

interface IReadFailureCase {
  readonly name: string;
  readonly error: unknown;
  readonly message: (path: string) => string;
}

const readFileText = vi.mocked(
  readFile as (path: PathLike, encoding: BufferEncoding) => Promise<string>,
);
const readDirEntries = vi.mocked(
  readdir as (path: PathLike, options: { withFileTypes: true }) => Promise<Dirent[]>,
);
const resolveRealPath = vi.mocked(realpath as (path: PathLike) => Promise<string>);
const statPath = vi.mocked(stat as (path: PathLike) => Promise<Stats>);

function errnoError(code: string): Error {
  return Object.assign(new Error(`${code}: operation failed`), { code });
}

function rejectAt<A extends unknown[], R>(
  mock: Mock<(path: PathLike, ...args: A) => Promise<R>>,
  target: string,
  error: unknown,
): void {
  const passThrough = mock.getMockImplementation()!;
  mock.mockImplementation((path, ...args) =>
    path === target ? Promise.reject(error) : passThrough(path, ...args),
  );
}

function serveDirectoryAs(root: string, dirPath: string): void {
  const passThroughStat = statPath.getMockImplementation()!;
  const passThroughRealPath = resolveRealPath.getMockImplementation()!;
  const passThroughReadDir = readDirEntries.getMockImplementation()!;
  const passThroughReadFile = readFileText.getMockImplementation()!;

  statPath.mockImplementation((path) => passThroughStat(path === root ? dirPath : path));
  resolveRealPath.mockImplementation((path) =>
    path === root ? Promise.resolve(root) : passThroughRealPath(path),
  );
  readDirEntries.mockImplementation((path, options) =>
    passThroughReadDir(path === root ? dirPath : path, options),
  );
  readFileText.mockImplementation((path, encoding) =>
    passThroughReadFile(join(dirPath, basename(String(path))), encoding),
  );
}

async function catchError(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

const READ_FAILURE_CASES: readonly IReadFailureCase[] = [
  {
    name: 'EACCES',
    error: errnoError('EACCES'),
    message: (path) => `Permission denied reading "${path}"`,
  },
  {
    name: 'EPERM',
    error: errnoError('EPERM'),
    message: (path) => `Permission denied reading "${path}"`,
  },
  {
    name: 'ENOENT',
    error: errnoError('ENOENT'),
    message: (path) => `File "${path}" does not exist`,
  },
  {
    name: 'an error without a code',
    error: new Error('disk failure'),
    message: (path) => `Failed to read "${path}": disk failure`,
  },
  {
    name: 'an error with a numeric code',
    error: Object.assign(new Error('disk failure'), { code: 5 }),
    message: (path) => `Failed to read "${path}": disk failure`,
  },
  {
    name: 'a thrown string',
    error: 'disk failure',
    message: (path) => `Failed to read "${path}": disk failure`,
  },
  {
    name: 'a thrown null',
    error: null,
    message: (path) => `Failed to read "${path}": null`,
  },
];

describe('Application SearchEngine directory read errors', () => {
  afterEach(() => {
    readFileText.mockReset();
    readDirEntries.mockReset();
    resolveRealPath.mockReset();
    statPath.mockReset();
  });

  test.each(READ_FAILURE_CASES)(
    'should wrap $name while reading a file of the directory into IndexDirectoryError',
    async ({ error, message }) => {
      const corpus = await createTempCorpus({ 'a.txt': 'alpha', 'b.txt': 'beta' });

      try {
        const filePath = join(corpus.dirPath, 'b.txt');
        rejectAt(readFileText, filePath, error);
        const engine = new SearchEngine();

        const caught = await catchError(() => engine.index(corpus.dirPath));

        expect(caught).toBeInstanceOf(IndexDirectoryError);
        expect(caught).toMatchObject({
          directoryPath: corpus.dirPath,
          message: message(filePath),
          cause: error,
        });
        expect(engine.isIndexed).toBe(false);
      } finally {
        await corpus.cleanup();
      }
    },
  );

  test.each([
    {
      name: 'a permission error while listing a subdirectory',
      fail: (path: string) => rejectAt(readDirEntries, path, errnoError('EACCES')),
      message: (path: string) => `Permission denied reading "${path}"`,
    },
    {
      name: 'a permission error while resolving a subdirectory',
      fail: (path: string) => rejectAt(resolveRealPath, path, errnoError('EACCES')),
      message: (path: string) => `Permission denied reading "${path}"`,
    },
    {
      name: 'a subdirectory removed before it is listed',
      fail: (path: string) => rejectAt(readDirEntries, path, errnoError('ENOENT')),
      message: (path: string) => `Directory "${path}" does not exist`,
    },
    {
      name: 'a subdirectory removed before it is resolved',
      fail: (path: string) => rejectAt(resolveRealPath, path, errnoError('ENOENT')),
      message: (path: string) => `Directory "${path}" does not exist`,
    },
  ])('should report $name with the subdirectory path', async ({ fail, message }) => {
    const corpus = await createTempCorpus({ 'a.txt': 'alpha', 'sub/b.txt': 'beta' });

    try {
      const subPath = join(corpus.dirPath, 'sub');
      fail(subPath);

      const caught = await catchError(() => new SearchEngine().index(corpus.dirPath));

      expect(caught).toBeInstanceOf(IndexDirectoryError);
      expect(caught).toMatchObject({
        directoryPath: corpus.dirPath,
        message: message(subPath),
      });
    } finally {
      await corpus.cleanup();
    }
  });

  test('should report a permission error on the directory itself with the directory path', async () => {
    const corpus = await createTempCorpus({ 'a.txt': 'alpha' });

    try {
      rejectAt(statPath, corpus.dirPath, errnoError('EPERM'));

      const caught = await catchError(() => new SearchEngine().index(corpus.dirPath));

      expect(caught).toBeInstanceOf(IndexDirectoryError);
      expect(caught).toMatchObject({
        directoryPath: corpus.dirPath,
        message: `Permission denied reading "${corpus.dirPath}"`,
      });
    } finally {
      await corpus.cleanup();
    }
  });

  test('should keep the file system error as the cause when the added path does not exist', async () => {
    const corpus = await createTempCorpus({});

    try {
      const missingPath = join(corpus.dirPath, 'missing.txt');
      const engine = new SearchEngine();
      engine.indexDocuments([{ source: 'kept.txt', rawText: 'kept bread' }]);

      const caught = await catchError(() => engine.add(missingPath));

      expect(caught).toBeInstanceOf(IndexDirectoryError);
      expect(caught).toMatchObject({
        directoryPath: missingPath,
        message: `Path "${missingPath}" does not exist`,
        cause: { code: 'ENOENT' },
      });
    } finally {
      await corpus.cleanup();
    }
  });

  test.each(READ_FAILURE_CASES)(
    'should wrap $name while reading a single added file and keep the index',
    async ({ error, message }) => {
      const corpus = await createTempCorpus({ 'note.txt': 'fresh bread' });

      try {
        const filePath = join(corpus.dirPath, 'note.txt');
        rejectAt(readFileText, filePath, error);
        const engine = new SearchEngine();
        engine.indexDocuments([{ source: 'kept.txt', rawText: 'kept bread' }]);

        const caught = await catchError(() => engine.add(filePath));

        expect(caught).toBeInstanceOf(IndexDirectoryError);
        expect(caught).toMatchObject({
          directoryPath: filePath,
          message: message(filePath),
          cause: error,
        });
        expect(engine.search('bread').hits.map((hit) => hit.source)).toStrictEqual(['kept.txt']);
      } finally {
        await corpus.cleanup();
      }
    },
  );

  test.each([
    { root: 'C:\\', expected: 'C:\\note.txt' },
    { root: 'C:\\\\', expected: 'C:\\note.txt' },
    { root: 'C:\\//', expected: 'C:\\note.txt' },
    { root: 'C:/', expected: 'C:/note.txt' },
    { root: '/', expected: '/note.txt' },
    { root: '//', expected: '/note.txt' },
    { root: '\\', expected: '\\note.txt' },
    { root: 'docs', expected: 'docs/note.txt' },
  ])('should keep the root separator of $root in the source of a file at the root', async ({ root, expected }) => {
    const corpus = await createTempCorpus({ 'note.txt': 'signal root' });

    try {
      serveDirectoryAs(root, corpus.dirPath);
      const engine = new SearchEngine();

      await engine.index(root);

      expect(engine.search('signal').hits.map((hit) => hit.source)).toStrictEqual([expected]);
    } finally {
      await corpus.cleanup();
    }
  });
});
