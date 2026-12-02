import { describe, expect, test } from 'vitest';
import { ParseError, parseQuery } from '../../../../src/domain/query-parser/public-api.js';

describe('Domain QueryParser Error', () => {
  describe(ParseError.name, () => {
    test('should be an Error subclass named ParseError that keeps its message', () => {
      const error = new ParseError('unexpected token');

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(ParseError);
      expect(error.name).toBe('ParseError');
      expect(error.message).toBe('unexpected token');
    });

    test.each([
      { query: 'cat AND', message: 'Unexpected end of query' },
      { query: '(cat', message: 'Unclosed "(" in query: expected ")"' },
      { query: '"cat', message: 'Unclosed quote in phrase query' },
      { query: 'AND OR NOT', message: 'Unexpected token "AND": expected operand' },
    ])('should carry exact ParseError message when thrown for $query', ({ query, message }) => {
      let caught: unknown;
      try {
        parseQuery(query);
      } catch (error: unknown) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(ParseError);
      expect(caught).toMatchObject({ message });
    });
  });
});
