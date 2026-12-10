import { readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { IndexFileError, SearchEngine } from '../../../../src/application/search-engine/public-api.js';
import { README_CORPUS, createTempCorpus } from './fixtures.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: vi.fn(actual.rename),
    stat: vi.fn(actual.stat),
  };
});

function systemError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function lastTempPath(): string {
  const path = vi.mocked(rename).mock.calls.at(-1)![0];
  return String(path);
}

function indexedEngine(): SearchEngine {
  const engine = new SearchEngine();
  engine.indexDocuments(README_CORPUS);
  return engine;
}

describe('Application SearchEngine index file writing', () => {
  beforeEach(() => {
    vi.mocked(rename).mockClear();
  });

  test('should write through a temporary file named after the index file, the process id and a positive counter', async () => {
    const temp = await createTempCorpus({});
    try {
      const filePath = join(temp.dirPath, 'docs.bin');
      const engine = indexedEngine();

      await engine.save(filePath);
      const firstTemp = lastTempPath();
      await engine.save(filePath);
      const secondTemp = lastTempPath();

      for (const tempPath of [firstTemp, secondTemp]) {
        const prefix = `${filePath}.${process.pid}.`;
        expect(tempPath.startsWith(prefix)).toBe(true);
        expect(tempPath.endsWith('.tmp')).toBe(true);
        expect(tempPath.slice(prefix.length, -'.tmp'.length)).toMatch(/^[1-9]\d*$/);
      }
      expect(secondTemp).not.toBe(firstTemp);
      expect(await readdir(temp.dirPath)).toStrictEqual(['docs.bin']);
    } finally {
      await temp.cleanup();
    }
  });

  test('should fail without touching a temporary file that it did not create', async () => {
    const temp = await createTempCorpus({});
    try {
      const filePath = join(temp.dirPath, 'docs.bin');
      const engine = indexedEngine();
      await engine.save(filePath);
      const savedBytes = await readFile(filePath);
      const leftoverPath = lastTempPath().replace(
        /\.(\d+)\.tmp$/,
        (_match, counter: string) => `.${Number(counter) + 1}.tmp`,
      );
      await writeFile(leftoverPath, 'left by an earlier save');

      await expect(engine.save(filePath)).rejects.toMatchObject({
        name: IndexFileError.name,
        filePath,
        cause: { code: 'EEXIST' },
      });

      expect(await readFile(leftoverPath, 'utf8')).toBe('left by an earlier save');
      expect(await readFile(filePath)).toStrictEqual(savedBytes);

      await engine.save(filePath);
      expect((await readdir(temp.dirPath)).sort()).toStrictEqual(
        ['docs.bin', basename(leftoverPath)].sort(),
      );
    } finally {
      await temp.cleanup();
    }
  });

  test('should remove its own temporary file and keep the old index file when the rename fails', async () => {
    const temp = await createTempCorpus({ 'docs.bin': 'previous content' });
    try {
      const filePath = join(temp.dirPath, 'docs.bin');
      const renameError = systemError('EPERM', 'EPERM: operation not permitted, rename');
      vi.mocked(rename).mockRejectedValueOnce(renameError);

      await expect(indexedEngine().save(filePath)).rejects.toMatchObject({
        name: IndexFileError.name,
        filePath,
        message: `Cannot write index file "${filePath}": EPERM: operation not permitted, rename`,
        cause: renameError,
      });

      expect(await readdir(temp.dirPath)).toStrictEqual(['docs.bin']);
      expect(await readFile(filePath, 'utf8')).toBe('previous content');
    } finally {
      await temp.cleanup();
    }
  });

  test('should reject the save when checking the index file path fails with an error other than ENOENT', async () => {
    const temp = await createTempCorpus({});
    try {
      const filePath = join(temp.dirPath, 'docs.bin');
      const statError = systemError('EACCES', 'EACCES: permission denied, stat');
      vi.mocked(stat).mockRejectedValueOnce(statError);

      await expect(indexedEngine().save(filePath)).rejects.toMatchObject({
        name: IndexFileError.name,
        filePath,
        message: `Cannot write index file "${filePath}": EACCES: permission denied, stat`,
        cause: statError,
      });

      expect(await readdir(temp.dirPath)).toStrictEqual([]);
    } finally {
      await temp.cleanup();
    }
  });
});
