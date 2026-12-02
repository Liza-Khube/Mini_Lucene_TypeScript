import { tokenize } from '../text-analyzer/public-api.js';
import { ParseError } from './error.js';

export type QueryToken =
  | { readonly type: 'TERM'; readonly value: string }
  | { readonly type: 'FUZZY'; readonly value: string }
  | { readonly type: 'PHRASE'; readonly terms: readonly string[] }
  | { readonly type: 'AND' }
  | { readonly type: 'OR' }
  | { readonly type: 'NOT' }
  | { readonly type: 'LPAREN' }
  | { readonly type: 'RPAREN' };

function isWordBoundary(ch: string): boolean {
  return ch === '"' || ch === '(' || ch === ')' || ch === '~' || /\s/.test(ch);
}

function pushWordToken(rawWord: string, tokens: QueryToken[]): void {
  if (rawWord === 'AND') {
    tokens.push({ type: 'AND' });
    return;
  }
  if (rawWord === 'OR') {
    tokens.push({ type: 'OR' });
    return;
  }
  if (rawWord === 'NOT') {
    tokens.push({ type: 'NOT' });
    return;
  }

  const terms = tokenize(rawWord).map((token) => token.term);
  if (terms.length === 1) {
    tokens.push({ type: 'TERM', value: terms[0]! });
  } else if (terms.length > 1) {
    tokens.push({ type: 'PHRASE', terms });
  }
}

function pushFuzzyWordToken(rawWord: string, nextChar: string, tokens: QueryToken[]): void {
  if (nextChar !== '' && !isWordBoundary(nextChar)) {
    throw new ParseError(
      'Fuzzy search operator "~" cannot be followed by characters without a separator',
    );
  }
  if (rawWord === 'AND' || rawWord === 'OR' || rawWord === 'NOT') {
    throw new ParseError(`Fuzzy search operator "~" cannot be applied to operator "${rawWord}"`);
  }

  const terms = tokenize(rawWord).map((token) => token.term);
  if (terms.length === 0) {
    throw new ParseError('Fuzzy search operator "~" must immediately follow a single term');
  }
  if (terms.length !== 1) {
    throw new ParseError('Fuzzy search operator "~" cannot be applied to phrases');
  }

  tokens.push({ type: 'FUZZY', value: terms[0]! });
}

export function tokenizeQuery(query: string): QueryToken[] {
  const tokens: QueryToken[] = [];
  let i = 0;

  while (i < query.length) {
    const ch = query.charAt(i);

    if (ch === '~') {
      if (query.charAt(i - 1) === '"') {
        throw new ParseError('Fuzzy search operator "~" cannot be applied to phrases');
      }
      throw new ParseError('Fuzzy search operator "~" must immediately follow a single term');
    }

    if (ch === '(') {
      tokens.push({ type: 'LPAREN' });
      i += 1;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'RPAREN' });
      i += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (ch === '"') {
      const closeIndex = query.indexOf('"', i + 1);
      if (closeIndex === -1) {
        throw new ParseError('Unclosed quote in phrase query');
      }

      const rawPhrase = query.slice(i + 1, closeIndex);
      const terms = tokenize(rawPhrase).map((token) => token.term);
      if (terms.length === 0) {
        throw new ParseError('Phrase query must contain at least one term');
      }

      tokens.push({ type: 'PHRASE', terms });
      i = closeIndex + 1;
      continue;
    }

    const start = i;
    while (i < query.length && !isWordBoundary(query.charAt(i))) {
      i += 1;
    }
    const rawWord = query.slice(start, i);
    if (query.charAt(i) === '~') {
      i += 1;
      pushFuzzyWordToken(rawWord, query.charAt(i), tokens);
    } else {
      pushWordToken(rawWord, tokens);
    }
  }

  return tokens;
}
