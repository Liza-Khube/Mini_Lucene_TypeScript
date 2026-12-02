export class MalformedDataError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MalformedDataError';
  }
}

export class CorruptedIndexError extends Error {
  constructor(detail: string, options?: ErrorOptions) {
    super(`Corrupted index data: ${detail}`, options);
    this.name = 'CorruptedIndexError';
  }
}
