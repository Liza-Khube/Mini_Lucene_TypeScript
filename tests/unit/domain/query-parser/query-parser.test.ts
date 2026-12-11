import { describe, expect, test } from 'vitest';
import {
  MAX_NESTING_DEPTH,
  ParseError,
  parseQuery,
} from '../../../../src/domain/query-parser/public-api.js';
import { EMPTY, and, fuzzy, nest, not, or, parsed, phrase, term } from './fixtures.js';

function expectParseError(query: string, expectedMessage: string): void {
  let caught: unknown;
  try {
    parseQuery(query);
  } catch (error: unknown) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(ParseError);
  expect(caught).toMatchObject({ message: expectedMessage });
}

describe('Domain QueryParser', () => {
  describe(parseQuery.name, () => {
    describe('empty queries', () => {
      test.each([
        ['empty string', ''],
        ['single space', ' '],
        ['multiple spaces', '    '],
        ['tab', '\t'],
        ['newline', '\n'],
        ['mixed whitespace', ' \t\r\n '],
        ['exclamation marks', '!!!'],
        ['punctuation', ',.;:'],
        ['hyphens', '---'],
        ['emoji', '🐱'],
        ['non-latin letters', 'кіт'],
        ['empty phrase', '""'],
        ['phrase of spaces', '"   "'],
        ['phrase of exclamation marks', '"!!!"'],
        ['phrase of non-latin letters', '"кіт"'],
      ])(
        'should return empty outcome (not an error) for %s (%j) because it contains no tokens',
        (_description, query) => {
          expect(parseQuery(query)).toStrictEqual(EMPTY);
        },
      );
    });

    describe('words and phrases without tokens next to other operands and operators', () => {
      const WITHOUT_TOKENS = ['""', '"   "', '"!!!"', '"кіт"', '!!!', 'кіт'];
      const inPositions = (...templates: string[]): string[] =>
        templates.flatMap((template) => WITHOUT_TOKENS.map((text) => template.replace('X', text)));

      test.each(inPositions('cat X', 'X cat'))(
        'should drop the text without tokens and parse %j as cat',
        (query) => {
          expect(parseQuery(query)).toStrictEqual(parsed(term('cat')));
        },
      );

      test.each(inPositions('cat AND X', 'cat OR X', 'NOT X'))(
        'should throw ParseError for the operator left without an operand in %j',
        (query) => {
          expectParseError(query, 'Unexpected end of query');
        },
      );

      test.each(inPositions('(X)'))(
        'should throw ParseError for the group left empty in %j',
        (query) => {
          expectParseError(query, 'Empty parenthesized group "()" is not allowed');
        },
      );

      test.each([
        ...inPositions('X AND cat').map((query) => ({ query, operator: 'AND' })),
        ...inPositions('X OR cat').map((query) => ({ query, operator: 'OR' })),
      ])('should throw ParseError for the leading $operator in $query', ({ query, operator }) => {
        expectParseError(query, `Unexpected token "${operator}": expected operand`);
      });
    });

    describe('terms', () => {
      test.each([
        { query: 'cat', expected: 'cat' },
        { query: 'Cat', expected: 'cat' },
        { query: 'CAT', expected: 'cat' },
        { query: '  cat  ', expected: 'cat' },
        { query: '\tcat\n', expected: 'cat' },
        { query: 'cat2', expected: 'cat2' },
        { query: '2024', expected: '2024' },
        { query: 'c4t', expected: 'c4t' },
        { query: 'zebra9', expected: 'zebra9' },
        { query: 'AZ09', expected: 'az09' },
        { query: '\u212Aelvin', expected: 'kelvin' },
      ])('should parse $query into a term node with value "$expected"', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(term(expected)));
      });

      test.each([
        { query: '\u0130stanbul', expected: phrase('i', 'stanbul') },
        { query: 'e-mail', expected: phrase('e', 'mail') },
        { query: 'rock-OR-roll', expected: phrase('rock', 'or', 'roll') },
        { query: 'NOT-cat', expected: phrase('not', 'cat') },
        { query: 'a`b', expected: phrase('a', 'b') },
        { query: 'a{b', expected: phrase('a', 'b') },
        { query: 'a@b', expected: phrase('a', 'b') },
        { query: 'a[b', expected: phrase('a', 'b') },
        { query: 'a/b', expected: phrase('a', 'b') },
        { query: 'a:b', expected: phrase('a', 'b') },
      ])('should tokenize $query like documents into $expected', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(expected));
      });

      test.each([
        { query: 'cat-dog', expected: phrase('cat', 'dog') },
        { query: 'cat,dog', expected: phrase('cat', 'dog') },
        { query: 'cat.dog', expected: phrase('cat', 'dog') },
        { query: 'cat_dog', expected: phrase('cat', 'dog') },
        { query: 'cat/dog', expected: phrase('cat', 'dog') },
        { query: "don't", expected: phrase('don', 't') },
        { query: 'café', expected: term('caf') },
        { query: 'naïve', expected: phrase('na', 've') },
        { query: '🐱 cat', expected: term('cat') },
        { query: 'кіт cat', expected: term('cat') },
      ])(
        'should tokenize punctuation-joined characters in $query into a phrase or term like documents',
        ({ query, expected }) => {
          expect(parseQuery(query)).toStrictEqual(parsed(expected));
        },
      );

      test.each([
        { query: 'catt', expected: 'catt' },
        { query: 'running', expected: 'running' },
        { query: 'People', expected: 'people' },
      ])('should not stem the term $query', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(term(expected)));
      });

      test.each(['the', 'THE', 'a', 'is', 'with'])(
        'should keep the stop-word %j as a regular term',
        (query) => {
          expect(parseQuery(query)).toStrictEqual(parsed(term(query.toLowerCase())));
        },
      );
    });

    describe('operator recognition', () => {
      test.each([
        { query: 'and', expected: 'and' },
        { query: 'or', expected: 'or' },
        { query: 'not', expected: 'not' },
        { query: 'And', expected: 'and' },
        { query: 'Or', expected: 'or' },
        { query: 'Not', expected: 'not' },
        { query: 'aNd', expected: 'and' },
        { query: 'oR', expected: 'or' },
        { query: 'nOt', expected: 'not' },
      ])(
        'should treat $query as an ordinary term "$expected" because operators are uppercase only',
        ({ query, expected }) => {
          expect(parseQuery(query)).toStrictEqual(parsed(term(expected)));
        },
      );

      test.each([
        { query: 'cat and dog', expected: and(and(term('cat'), term('and')), term('dog')) },
        { query: 'cat or dog', expected: and(and(term('cat'), term('or')), term('dog')) },
        { query: 'not cat', expected: and(term('not'), term('cat')) },
        { query: 'cat And dog', expected: and(and(term('cat'), term('and')), term('dog')) },
      ])(
        'should parse lowercase / mixed-case operators in $query as plain terms joined by implicit AND',
        ({ query, expected }) => {
          expect(parseQuery(query)).toStrictEqual(parsed(expected));
        },
      );

      test.each([
        { query: 'ANDROID', expected: 'android' },
        { query: 'ORANGE', expected: 'orange' },
        { query: 'NOTE', expected: 'note' },
        { query: 'NOTHING', expected: 'nothing' },
        { query: 'ORDER', expected: 'order' },
        { query: 'BAND', expected: 'band' },
        { query: 'CANDY', expected: 'candy' },
        { query: 'AND1', expected: 'and1' },
        { query: 'OR2', expected: 'or2' },
        { query: 'NOT3', expected: 'not3' },
      ])('should not mistake the word $query for an operator', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(term(expected)));
      });

      test.each([
        { query: 'cat AND dog', expected: and(term('cat'), term('dog')) },
        { query: 'cat OR dog', expected: or(term('cat'), term('dog')) },
        { query: 'NOT cat', expected: not(term('cat')) },
        { query: 'cat AND NOT dog', expected: and(term('cat'), not(term('dog'))) },
        { query: 'cat OR NOT dog', expected: or(term('cat'), not(term('dog'))) },
        { query: 'NOT cat AND NOT dog', expected: and(not(term('cat')), not(term('dog'))) },
        { query: 'NOT NOT cat', expected: not(not(term('cat'))) },
        {
          query: 'cat AND dog OR NOT bird',
          expected: or(and(term('cat'), term('dog')), not(term('bird'))),
        },
      ])(
        'should parse the uppercase operator query $query into the expected AST',
        ({ query, expected }) => {
          expect(parseQuery(query)).toStrictEqual(parsed(expected));
        },
      );
    });

    describe('whitespace handling', () => {
      test.each([
        { messy: '  cat \t AND \n dog  ', clean: 'cat AND dog' },
        { messy: 'cat      OR      dog', clean: 'cat OR dog' },
        { messy: '(cat)AND(dog)', clean: '(cat) AND (dog)' },
        { messy: 'cat AND(dog OR bird)', clean: 'cat AND (dog OR bird)' },
        { messy: 'NOT(cat)', clean: 'NOT cat' },
        { messy: '(  cat  )', clean: '(cat)' },
        { messy: '(cat)AND(dog OR NOT(bird))', clean: '(cat) AND (dog OR NOT (bird))' },
      ])('should parse $messy the same way as the normalized $clean', ({ messy, clean }) => {
        expect(parseQuery(messy)).toStrictEqual(parseQuery(clean));
      });
    });

    describe('implicit AND', () => {
      test.each([
        { query: 'people soup', expected: and(term('people'), term('soup')) },
        { query: 'cat dog bird', expected: and(and(term('cat'), term('dog')), term('bird')) },
        { query: 'cat NOT dog', expected: and(term('cat'), not(term('dog'))) },
        { query: 'cat (dog OR bird)', expected: and(term('cat'), or(term('dog'), term('bird'))) },
        { query: '(cat) (dog)', expected: and(term('cat'), term('dog')) },
        { query: 'cat "brown pillow"', expected: and(term('cat'), phrase('brown', 'pillow')) },
        { query: '"brown pillow" cat', expected: and(phrase('brown', 'pillow'), term('cat')) },
        { query: '"brown pillow"cat', expected: and(phrase('brown', 'pillow'), term('cat')) },
        {
          query: '"brown pillow""red cat"',
          expected: and(phrase('brown', 'pillow'), phrase('red', 'cat')),
        },
        {
          query: '"brown pillow""red cat"dog',
          expected: and(and(phrase('brown', 'pillow'), phrase('red', 'cat')), term('dog')),
        },
      ])('should join adjacent operands of $query with AND', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(expected));
      });

      test.each([
        { implicit: 'people soup', explicit: 'people AND soup' },
        { implicit: 'cat dog bird', explicit: 'cat AND dog AND bird' },
        { implicit: 'cat NOT dog', explicit: 'cat AND NOT dog' },
        { implicit: 'cat (dog OR bird)', explicit: 'cat AND (dog OR bird)' },
        { implicit: '(cat) (dog)', explicit: '(cat) AND (dog)' },
        { implicit: 'cat "brown pillow"', explicit: 'cat AND "brown pillow"' },
      ])(
        'should produce the same AST for $implicit as for the explicit $explicit',
        ({ implicit, explicit }) => {
          expect(parseQuery(implicit)).toStrictEqual(parseQuery(explicit));
        },
      );

      test.each([
        { query: 'cat dog AND bird', expected: and(and(term('cat'), term('dog')), term('bird')) },
        { query: 'cat AND dog bird', expected: and(and(term('cat'), term('dog')), term('bird')) },
      ])(
        'should mix implicit and explicit AND in $query with left associativity',
        ({ query, expected }) => {
          expect(parseQuery(query)).toStrictEqual(parsed(expected));
        },
      );

      test.each([
        { query: 'cat dog OR bird', expected: or(and(term('cat'), term('dog')), term('bird')) },
        { query: 'cat OR dog bird', expected: or(term('cat'), and(term('dog'), term('bird'))) },
      ])(
        'should give implicit AND the same precedence as explicit AND in $query',
        ({ query, expected }) => {
          expect(parseQuery(query)).toStrictEqual(parsed(expected));
        },
      );

      test('should apply NOT only to the operand directly after it, not to the following implicit AND operand', () => {
        expect(parseQuery('NOT cat dog')).toStrictEqual(parsed(and(not(term('cat')), term('dog'))));
      });
    });

    describe('operator precedence and associativity', () => {
      test.each([
        { query: 'cat OR dog AND bird', expected: or(term('cat'), and(term('dog'), term('bird'))) },
        { query: 'cat AND dog OR bird', expected: or(and(term('cat'), term('dog')), term('bird')) },
        { query: 'NOT cat AND dog', expected: and(not(term('cat')), term('dog')) },
        { query: 'cat AND NOT dog', expected: and(term('cat'), not(term('dog'))) },
        { query: 'NOT cat OR dog', expected: or(not(term('cat')), term('dog')) },
        { query: 'cat OR NOT dog', expected: or(term('cat'), not(term('dog'))) },
        {
          query: 'cat OR dog AND bird OR fish',
          expected: or(or(term('cat'), and(term('dog'), term('bird'))), term('fish')),
        },
      ])('should apply the precedence NOT > AND > OR in $query', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(expected));
      });

      test.each([
        {
          query: 'cat AND dog AND bird',
          expected: and(and(term('cat'), term('dog')), term('bird')),
        },
        { query: 'cat OR dog OR bird', expected: or(or(term('cat'), term('dog')), term('bird')) },
      ])('should group repeated operators in $query from the left', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(expected));
      });

      test.each([
        {
          query: '(cat OR dog) AND bird',
          expected: and(or(term('cat'), term('dog')), term('bird')),
        },
        {
          query: 'cat AND (dog OR bird)',
          expected: and(term('cat'), or(term('dog'), term('bird'))),
        },
        {
          query: '(cat OR dog) AND (bird OR fish)',
          expected: and(or(term('cat'), term('dog')), or(term('bird'), term('fish'))),
        },
        { query: 'NOT (cat OR dog)', expected: not(or(term('cat'), term('dog'))) },
        { query: 'NOT (cat AND NOT dog)', expected: not(and(term('cat'), not(term('dog')))) },
        {
          query: 'cat AND (dog AND bird)',
          expected: and(term('cat'), and(term('dog'), term('bird'))),
        },
      ])('should let parentheses override the default order in $query', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(expected));
      });
    });

    describe('parentheses', () => {
      test.each(['(cat)', '((cat))', '((((cat))))', '( ( cat ) )'])(
        'should unwrap redundant parentheses in %j so the result equals the plain term',
        (query) => {
          expect(parseQuery(query)).toStrictEqual(parsed(term('cat')));
        },
      );

      test('should keep redundant parentheses around a sub-expression transparent', () => {
        expect(parseQuery('cat AND ((dog))')).toStrictEqual(parsed(and(term('cat'), term('dog'))));
      });

      test('should limit parentheses nesting to the documented 50 levels', () => {
        expect(MAX_NESTING_DEPTH).toBe(50);
        expect(parseQuery(nest(50, 'cat'))).toStrictEqual(parsed(term('cat')));
        expectParseError(nest(51, 'cat'), 'Parentheses nesting depth exceeds maximum of 50');
      });

      test(`should accept parentheses nested exactly ${MAX_NESTING_DEPTH} levels deep`, () => {
        expect(parseQuery(nest(MAX_NESTING_DEPTH, 'cat'))).toStrictEqual(parsed(term('cat')));
      });

      test(`should accept a boolean expression nested exactly ${MAX_NESTING_DEPTH} levels deep`, () => {
        expect(parseQuery(nest(MAX_NESTING_DEPTH, 'cat OR dog'))).toStrictEqual(
          parsed(or(term('cat'), term('dog'))),
        );
      });

      test.each([MAX_NESTING_DEPTH + 1, 1_000, 100_000])(
        'should throw ParseError (not a stack overflow) for parentheses nested %i levels deep',
        (depth) => {
          expectParseError(
            nest(depth, 'cat'),
            `Parentheses nesting depth exceeds maximum of ${MAX_NESTING_DEPTH}`,
          );
        },
      );

      test('should throw ParseError (not a stack overflow) for 100000 unclosed opening parentheses', () => {
        expectParseError(
          '('.repeat(100_000),
          `Parentheses nesting depth exceeds maximum of ${MAX_NESTING_DEPTH}`,
        );
      });

      test('should not count sequential (non-nested) groups towards the depth limit', () => {
        const count = MAX_NESTING_DEPTH * 2;
        const query = Array.from({ length: count }, () => '(cat)').join(' AND ');

        expect(() => parseQuery(query)).not.toThrow();
        expect(parseQuery(query)).toMatchObject({ kind: 'query', ast: { type: 'and' } });
      });
    });

    describe('phrases', () => {
      test.each([
        { query: '"brown pillow"', terms: ['brown', 'pillow'] },
        { query: '"Brown PILLOW"', terms: ['brown', 'pillow'] },
        { query: '"  brown    pillow  "', terms: ['brown', 'pillow'] },
        { query: '"brown-pillow"', terms: ['brown', 'pillow'] },
        { query: '"cat"', terms: ['cat'] },
        { query: '"one two three four five"', terms: ['one', 'two', 'three', 'four', 'five'] },
      ])('should parse $query into a phrase node with the terms $terms', ({ query, terms }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(phrase(...terms)));
      });

      test('should keep stop-words inside a phrase so the executor can account for their positions', () => {
        expect(parseQuery('"the brown pillow"')).toStrictEqual(
          parsed(phrase('the', 'brown', 'pillow')),
        );
      });

      test.each([
        { query: '"cat AND dog"', terms: ['cat', 'and', 'dog'] },
        { query: '"cat OR dog"', terms: ['cat', 'or', 'dog'] },
        { query: '"NOT cat"', terms: ['not', 'cat'] },
        { query: '"(cat)"', terms: ['cat'] },
      ])(
        'should treat operators and parentheses inside quotes in $query as plain separators / words',
        ({ query, terms }) => {
          expect(parseQuery(query)).toStrictEqual(parsed(phrase(...terms)));
        },
      );

      test.each([
        { query: '"brown pillow" AND cat', expected: and(phrase('brown', 'pillow'), term('cat')) },
        { query: 'cat OR "brown pillow"', expected: or(term('cat'), phrase('brown', 'pillow')) },
        { query: 'NOT "brown pillow"', expected: not(phrase('brown', 'pillow')) },
        {
          query: 'cat AND NOT "brown pillow"',
          expected: and(term('cat'), not(phrase('brown', 'pillow'))),
        },
        {
          query: 'cat OR "brown pillow" AND dog',
          expected: or(term('cat'), and(phrase('brown', 'pillow'), term('dog'))),
        },
        {
          query: '("brown pillow" OR cat) AND dog',
          expected: and(or(phrase('brown', 'pillow'), term('cat')), term('dog')),
        },
        { query: '("brown pillow")', expected: phrase('brown', 'pillow') },
      ])('should combine a phrase with other operators in $query', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(expected));
      });
    });

    describe('syntax errors', () => {
      test.each([
        { query: 'AND', message: 'Unexpected token "AND": expected operand' },
        { query: 'OR', message: 'Unexpected token "OR": expected operand' },
        { query: 'NOT', message: 'Unexpected end of query' },
        { query: 'cat AND', message: 'Unexpected end of query' },
        { query: 'cat OR', message: 'Unexpected end of query' },
        { query: 'cat NOT', message: 'Unexpected end of query' },
        { query: 'AND cat', message: 'Unexpected token "AND": expected operand' },
        { query: 'OR cat', message: 'Unexpected token "OR": expected operand' },
        { query: 'cat AND NOT', message: 'Unexpected end of query' },
        { query: '(cat AND)', message: 'Unexpected token ")": expected operand' },
        { query: '(AND cat)', message: 'Unexpected token "AND": expected operand' },
        { query: '(NOT)', message: 'Unexpected token ")": expected operand' },
      ])('should throw ParseError for the operator without an operand in $query', ({ query, message }) => {
        expectParseError(query, message);
      });

      test.each([
        { query: 'AND OR NOT', message: 'Unexpected token "AND": expected operand' },
        { query: 'cat AND OR dog', message: 'Unexpected token "OR": expected operand' },
        { query: 'cat AND AND dog', message: 'Unexpected token "AND": expected operand' },
        { query: 'cat OR OR dog', message: 'Unexpected token "OR": expected operand' },
        { query: 'cat OR AND dog', message: 'Unexpected token "AND": expected operand' },
        { query: 'NOT AND cat', message: 'Unexpected token "AND": expected operand' },
        { query: 'NOT OR cat', message: 'Unexpected token "OR": expected operand' },
        { query: 'cat AND NOT AND dog', message: 'Unexpected token "AND": expected operand' },
      ])('should throw ParseError for the consecutive operators in $query', ({ query, message }) => {
        expectParseError(query, message);
      });

      test.each([
        { query: '(cat', message: 'Unclosed "(" in query: expected ")"' },
        { query: 'cat)', message: 'Unexpected token ")"' },
        { query: '((cat)', message: 'Unclosed "(" in query: expected ")"' },
        { query: '(cat))', message: 'Unexpected token ")"' },
        { query: '(', message: 'Unexpected end of query' },
        { query: ')', message: 'Unexpected token ")": expected operand' },
        { query: ')cat(', message: 'Unexpected token ")": expected operand' },
        { query: '(cat))(dog', message: 'Unexpected token ")"' },
        { query: 'cat AND (dog OR bird', message: 'Unclosed "(" in query: expected ")"' },
        { query: 'cat AND dog) OR bird', message: 'Unexpected token ")"' },
      ])('should throw ParseError for the unbalanced parentheses in $query', ({ query, message }) => {
        expectParseError(query, message);
      });

      test.each(['()', '( )', '(())', 'cat AND ()', '() AND cat', 'NOT ()', 'cat ()'])(
        'should throw ParseError for the empty group in %j',
        (query) => {
          expectParseError(query, 'Empty parenthesized group "()" is not allowed');
        },
      );

      test.each([
        '"cat',
        'cat"',
        '"',
        'cat "',
        '"cat" "',
        '"cat" "dog',
        '"a" "b" "c',
        'cat AND "dog',
      ])('should throw ParseError for the unbalanced quotes in %j', (query) => {
        expectParseError(query, 'Unclosed quote in phrase query');
      });
    });

    describe('fuzzy terms', () => {
      test.each([
        { query: 'catt~', expected: 'catt' },
        { query: 'Cat~', expected: 'cat' },
        { query: '2024~', expected: '2024' },
        { query: 'café~', expected: 'caf' },
        { query: '  catt~  ', expected: 'catt' },
      ])('should parse $query into a fuzzy node with value "$expected"', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(fuzzy(expected)));
      });

      test.each([
        { query: 'cat dog~', expected: and(term('cat'), fuzzy('dog')) },
        { query: 'cat~ dog', expected: and(fuzzy('cat'), term('dog')) },
        { query: 'cat~ dog~', expected: and(fuzzy('cat'), fuzzy('dog')) },
        { query: 'catt~(dog)', expected: and(fuzzy('catt'), term('dog')) },
        { query: 'catt~"brown pillow"', expected: and(fuzzy('catt'), phrase('brown', 'pillow')) },
        { query: 'NOT catt~', expected: not(fuzzy('catt')) },
        {
          query: '(people OR humann~) AND NOT "brown pillow"',
          expected: and(or(term('people'), fuzzy('humann')), not(phrase('brown', 'pillow'))),
        },
      ])('should combine fuzzy terms with boolean operators and phrases in $query', ({ query, expected }) => {
        expect(parseQuery(query)).toStrictEqual(parsed(expected));
      });

      test.each(['~', '~cat', 'cat ~', '(cat)~', '(cat OR dog)~', 'cat~~', '---~', '!!!~'])(
        'should throw ParseError when "~" does not immediately follow a single term in %j',
        (query) => {
          expectParseError(query, 'Fuzzy search operator "~" must immediately follow a single term');
        },
      );

      test.each(['"brown pillow"~', '"cat"~', 'e-mail~', 'cat-dog~'])(
        'should throw ParseError when "~" is applied to a phrase in %j',
        (query) => {
          expectParseError(query, 'Fuzzy search operator "~" cannot be applied to phrases');
        },
      );

      test.each(['""~', '"   "~', '"!!!"~', '"кіт"~', 'cat ""~', '""~ cat'])(
        'should throw the phrase ParseError when "~" follows closing quotes of a phrase without tokens in %j',
        (query) => {
          expectParseError(query, 'Fuzzy search operator "~" cannot be applied to phrases');
        },
      );

      test.each(['AND', 'OR', 'NOT'])(
        'should throw ParseError when "~" is applied to operator %s',
        (operator) => {
          expectParseError(
            `${operator}~`,
            `Fuzzy search operator "~" cannot be applied to operator "${operator}"`,
          );
        },
      );

      test.each(['cat~2', 'cat~1', 'cat~dog'])(
        'should throw ParseError when "~" is followed by characters without a separator in %j',
        (query) => {
          expectParseError(
            query,
            'Fuzzy search operator "~" cannot be followed by characters without a separator',
          );
        },
      );
    });

    describe('robustness', () => {
      test('should be deterministic when parsing the same query twice', () => {
        const query = '(people OR soup) AND NOT "brown pillow" cat';

        expect(parseQuery(query)).toStrictEqual(parseQuery(query));
      });

      test('should return a plain AST that survives a JSON round trip unchanged', () => {
        const ast = parseQuery('(people OR soup) AND NOT "brown pillow" cat');

        expect(JSON.parse(JSON.stringify(ast))).toStrictEqual(ast);
      });

      test.each([
        '(((',
        ')))',
        '"""',
        'AND AND AND',
        'NOT NOT NOT',
        '~~~',
        '\0',
        '(("',
        'cat AND (',
        '"cat AND (dog',
        '((cat) AND',
        '🐱 AND 🐶',
        'AND '.repeat(500),
      ])('should throw nothing but ParseError for the malformed or unusual input %j', (query) => {
        let thrown: unknown;
        try {
          parseQuery(query);
        } catch (error) {
          thrown = error;
        }

        if (thrown !== undefined) {
          expect(thrown).toBeInstanceOf(ParseError);
        }
      });
    });
  });
});
