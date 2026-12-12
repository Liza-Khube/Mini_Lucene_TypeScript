import type { Dirent, PathLike, Stats } from 'node:fs';
import { readdir, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { SearchEngine } from '../../../../src/application/search-engine/public-api.js';
import { createTempCorpus } from './fixtures.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: vi.fn(actual.readdir),
    stat: vi.fn(actual.stat),
  };
});

type EntryKind = 'symbolic link' | 'special file';

const readDirEntries = vi.mocked(
  readdir as (path: PathLike, options: { withFileTypes: true }) => Promise<Dirent[]>,
);
const statPath = vi.mocked(stat as (path: PathLike) => Promise<Stats>);

function withOverrides<T extends object>(original: T, overrides: Partial<T>): T {
  return Object.assign(Object.create(original) as T, overrides);
}

async function reportEntriesAs(
  dirPath: string,
  kinds: Readonly<Record<string, EntryKind>>,
): Promise<void> {
  const entries = await readDirEntries(dirPath, { withFileTypes: true });
  readDirEntries.mockResolvedValueOnce(
    entries.map((entry) => {
      const kind = kinds[entry.name];
      if (kind === undefined) {
        return entry;
      }
      return withOverrides(entry, {
        isFile: () => false,
        isDirectory: () => false,
        isSymbolicLink: () => kind === 'symbolic link',
      });
    }),
  );
}

async function reportLinkTargetAsSpecialFile(linkPath: string): Promise<void> {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const targetStats = withOverrides(await actual.stat(linkPath), {
    isFile: () => false,
    isDirectory: () => false,
  });
  statPath.mockImplementation((path) =>
    path === linkPath ? Promise.resolve(targetStats) : actual.stat(path),
  );
}

describe('Application SearchEngine directory entry types', () => {
  afterEach(() => {
    readDirEntries.mockReset();
    statPath.mockReset();
  });

  test('should index a .txt file reached through a symbolic link and skip a linked file of another format', async () => {
    const corpus = await createTempCorpus({
      'plain.txt': 'signal plain',
      'linked.txt': 'signal linked',
      'linked.md': 'signal markdown',
    });

    try {
      await reportEntriesAs(corpus.dirPath, {
        'linked.txt': 'symbolic link',
        'linked.md': 'symbolic link',
      });

      const engine = new SearchEngine();
      const result = await engine.index(corpus.dirPath);

      expect(result.documentCount).toBe(2);
      expect(engine.search('signal').hits.map((hit) => hit.source).sort()).toStrictEqual([
        join(corpus.dirPath, 'linked.txt'),
        join(corpus.dirPath, 'plain.txt'),
      ]);
      expect(result.skippedFiles).toStrictEqual([
        {
          path: join(corpus.dirPath, 'linked.md'),
          reason: 'Unsupported file format (only .txt files are supported)',
        },
      ]);
    } finally {
      await corpus.cleanup();
    }
  });

  test('should skip a symbolic link whose target is neither a file nor a directory', async () => {
    const corpus = await createTempCorpus({
      'plain.txt': 'signal plain',
      'pipe.txt': 'signal pipe',
    });

    try {
      const linkPath = join(corpus.dirPath, 'pipe.txt');
      await reportEntriesAs(corpus.dirPath, { 'pipe.txt': 'symbolic link' });
      await reportLinkTargetAsSpecialFile(linkPath);

      const engine = new SearchEngine();
      const result = await engine.index(corpus.dirPath);

      expect(result.documentCount).toBe(1);
      expect(result.skippedFiles).toStrictEqual([
        { path: linkPath, reason: 'Unsupported entry type' },
      ]);
    } finally {
      await corpus.cleanup();
    }
  });

  test('should skip an entry that is neither a file, a directory nor a symbolic link', async () => {
    const corpus = await createTempCorpus({
      'plain.txt': 'signal plain',
      'socket.txt': 'signal socket',
    });

    try {
      await reportEntriesAs(corpus.dirPath, { 'socket.txt': 'special file' });

      const engine = new SearchEngine();
      const result = await engine.index(corpus.dirPath);

      expect(result.documentCount).toBe(1);
      expect(result.skippedFiles).toStrictEqual([
        { path: join(corpus.dirPath, 'socket.txt'), reason: 'Unsupported entry type' },
      ]);
    } finally {
      await corpus.cleanup();
    }
  });
});

describe('Application SearchEngine directory listing order', () => {
  afterEach(() => {
    readDirEntries.mockReset();
  });

  function listEntriesInReverse(): void {
    const passThrough = readDirEntries.getMockImplementation()!;
    readDirEntries.mockImplementation(async (path, options) =>
      (await passThrough(path, options)).reverse(),
    );
  }

  test('should give the same DocIds and skipped files when the file system lists entries in reverse', async () => {
    const corpus = await createTempCorpus({
      'a.txt': 'signal a',
      'b.txt': 'signal b',
      'c.md': 'signal c',
      'd.md': 'signal d',
      'sub/e.txt': 'signal e',
      'sub/f.md': 'signal f',
      'z.md': 'signal z',
    });

    try {
      listEntriesInReverse();

      const engine = new SearchEngine();
      const result = await engine.index(corpus.dirPath);

      expect(engine.search('signal').hits.map((hit) => [hit.docId, hit.source])).toStrictEqual([
        [0, join(corpus.dirPath, 'a.txt')],
        [1, join(corpus.dirPath, 'b.txt')],
        [2, join(corpus.dirPath, 'sub', 'e.txt')],
      ]);
      expect(result.skippedFiles.map((file) => file.path)).toStrictEqual([
        join(corpus.dirPath, 'c.md'),
        join(corpus.dirPath, 'd.md'),
        join(corpus.dirPath, 'sub', 'f.md'),
        join(corpus.dirPath, 'z.md'),
      ]);
    } finally {
      await corpus.cleanup();
    }
  });

  test('should index a directory reachable by two paths under the path that sorts first', async () => {
    const corpus = await createTempCorpus({ 'a/doc.txt': 'signal doc' });

    try {
      await symlink(join(corpus.dirPath, 'a'), join(corpus.dirPath, 'b'), 'junction');
      listEntriesInReverse();

      const engine = new SearchEngine();
      const result = await engine.index(corpus.dirPath);

      expect(result.documentCount).toBe(1);
      expect(engine.search('signal').hits.map((hit) => hit.source)).toStrictEqual([
        join(corpus.dirPath, 'a', 'doc.txt'),
      ]);
    } finally {
      await corpus.cleanup();
    }
  });
});
