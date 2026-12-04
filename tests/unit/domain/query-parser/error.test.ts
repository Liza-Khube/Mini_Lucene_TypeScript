import { describe, expect, test } from 'vitest';
import { ParseError } from '../../../../src/domain/query-parser/public-api.js';

describe('Domain QueryParser Error', () => {
  describe(ParseError.name, () => {
    test('should be an Error subclass named ParseError that keeps its message', () => {
      const error = new ParseError('unexpected token');

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(ParseError);
      expect(error.name).toBe('ParseError');
      expect(error.message).toBe('unexpected token');
    });
  });
});
