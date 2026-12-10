import { open, readFile, rename, rm, stat } from 'node:fs/promises';
import { getErrorCode } from './document-loader.js';
import { IndexFileError } from './errors.js';

let tempFileCounter = 0;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertFilePath(filePath: string): void {
  if (filePath.trim() === '') {
    throw new IndexFileError(filePath, 'Index file path must not be empty');
  }
}

function directoryError(filePath: string): IndexFileError {
  return new IndexFileError(filePath, `Path "${filePath}" is a directory, not an index file`);
}

function toReadError(filePath: string, error: unknown): IndexFileError {
  if (getErrorCode(error) === 'ENOENT') {
    return new IndexFileError(filePath, `Index file "${filePath}" does not exist`, { cause: error });
  }
  return new IndexFileError(
    filePath,
    `Cannot read index file "${filePath}": ${errorMessage(error)}`,
    { cause: error },
  );
}

function toWriteError(filePath: string, error: unknown): IndexFileError {
  if (getErrorCode(error) === 'ENOENT') {
    return new IndexFileError(filePath, `Directory for index file "${filePath}" does not exist`, {
      cause: error,
    });
  }
  return new IndexFileError(
    filePath,
    `Cannot write index file "${filePath}": ${errorMessage(error)}`,
    { cause: error },
  );
}

export async function readIndexFile(filePath: string): Promise<Uint8Array> {
  assertFilePath(filePath);

  try {
    if ((await stat(filePath)).isDirectory()) {
      throw directoryError(filePath);
    }
    return await readFile(filePath);
  } catch (error: unknown) {
    throw error instanceof IndexFileError ? error : toReadError(filePath, error);
  }
}

async function isExistingDirectory(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isDirectory();
  } catch (error: unknown) {
    if (getErrorCode(error) === 'ENOENT') {
      return false;
    }
    throw toWriteError(filePath, error);
  }
}

export async function writeIndexFile(filePath: string, bytes: Uint8Array): Promise<void> {
  assertFilePath(filePath);
  if (await isExistingDirectory(filePath)) {
    throw directoryError(filePath);
  }

  tempFileCounter += 1;
  const tempPath = `${filePath}.${process.pid}.${tempFileCounter}.tmp`;
  let createdTempFile = false;
  try {
    const handle = await open(tempPath, 'wx');
    createdTempFile = true;
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    await rename(tempPath, filePath);
  } catch (error: unknown) {
    if (createdTempFile) {
      await rm(tempPath, { force: true }).catch(() => undefined);
    }
    throw toWriteError(filePath, error);
  }
}
