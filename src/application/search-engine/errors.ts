export class IndexNotInitializedError extends Error {
  constructor() {
    super('Index is not initialized. Index a directory or document collection, or load an index file first.');
    this.name = 'IndexNotInitializedError';
  }
}

export class IndexFileError extends Error {
  readonly filePath: string;

  constructor(filePath: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'IndexFileError';
    this.filePath = filePath;
  }
}

export class IndexDirectoryError extends Error {
  readonly directoryPath: string;

  constructor(directoryPath: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'IndexDirectoryError';
    this.directoryPath = directoryPath;
  }
}
