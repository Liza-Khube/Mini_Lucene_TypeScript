import { describe, expect, test } from 'vitest';
import {
  CorruptedIndexError,
  MalformedDataError,
} from '../../../../src/infrastructure/serialization/public-api.js';

describe('Infrastructure Serialization Errors', () => {
  describe(MalformedDataError.name, () => {
    test('should be an Error subclass with expected name and message', () => {
      const error = new MalformedDataError('Truncated varint at offset 3');

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(MalformedDataError);
      expect(error.name).toBe('MalformedDataError');
      expect(error.message).toBe('Truncated varint at offset 3');
    });

    test('should keep an optional cause', () => {
      const cause = new TypeError('The encoded data was not valid for encoding utf-8');

      expect(new MalformedDataError('Invalid UTF-8 string at offset 7', { cause }).cause).toBe(cause);
    });
  });

  describe(CorruptedIndexError.name, () => {
    test('should be an Error subclass that prefixes the detail in its message', () => {
      const error = new CorruptedIndexError('checksum mismatch');

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(CorruptedIndexError);
      expect(error.name).toBe('CorruptedIndexError');
      expect(error.message).toBe('Corrupted index data: checksum mismatch');
    });

    test('should keep an optional cause', () => {
      const cause = new MalformedDataError('Truncated varint at offset 5');
      const error = new CorruptedIndexError(cause.message, { cause });

      expect(error.cause).toBe(cause);
      expect(error.message).toBe('Corrupted index data: Truncated varint at offset 5');
    });

    test('should not be confused with MalformedDataError', () => {
      expect(new CorruptedIndexError('x')).not.toBeInstanceOf(MalformedDataError);
      expect(new MalformedDataError('x')).not.toBeInstanceOf(CorruptedIndexError);
    });
  });
});
