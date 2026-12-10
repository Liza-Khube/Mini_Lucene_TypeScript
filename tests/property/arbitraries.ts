import fc from 'fast-check';

export const FC_SEED = Number(process.env.FC_SEED ?? 20261202);

export const FC_PARAMS: fc.Parameters<unknown> = {
  seed: FC_SEED,
  numRuns: 150,
};

export const FC_ENGINE_PARAMS: fc.Parameters<unknown> = {
  seed: FC_SEED,
  numRuns: 100,
};

export const STEM_FAMILY_WORDS: readonly string[] = [
  'cat',
  'cats',
  'dog',
  'dogs',
  'run',
  'running',
  'runs',
  'connect',
  'connected',
  'connecting',
  'operat',
  'operational',
  'operator',
  'real',
  'realize',
  'realization',
  'red',
  'green',
  'blue',
  '99',
  'z0',
];

export const STOP_WORDS_SAMPLE: readonly string[] = [
  'the',
  'and',
  'or',
  'not',
  'of',
  'in',
  'is',
  'to',
  'a',
];

export const TRICKY_LOWERCASE_CHARS: readonly string[] = ['\u212A', '\u0130'];

const ASCII_ALNUM_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');
const INTERNAL_PUNCT_CHARS = ['-', '_', '.', "'", '/'] as const;
const QUERY_KEYWORDS = new Set(['AND', 'OR', 'NOT']);

export const asciiAlnumCharArb: fc.Arbitrary<string> = fc.constantFrom(...ASCII_ALNUM_CHARS);

export const lowercaseAlnumCharArb: fc.Arbitrary<string> = fc.constantFrom(
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''),
);

export const lowercaseTokenArb: fc.Arbitrary<string> = fc.string({
  unit: lowercaseAlnumCharArb,
  minLength: 1,
  maxLength: 16,
});

export const stemFamilyWordArb: fc.Arbitrary<string> = fc.constantFrom(...STEM_FAMILY_WORDS);

export const stopWordArb: fc.Arbitrary<string> = fc.constantFrom(...STOP_WORDS_SAMPLE);

export const trickyUnicodeWordArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom(...TRICKY_LOWERCASE_CHARS),
    fc.string({ unit: asciiAlnumCharArb, minLength: 0, maxLength: 6 }),
    fc.string({ unit: asciiAlnumCharArb, minLength: 0, maxLength: 6 }),
  )
  .map(([tricky, prefix, suffix]) => `${prefix}${tricky}${suffix}`);

export const querySafeWordArb: fc.Arbitrary<string> = fc
  .oneof(
    { weight: 4, arbitrary: stemFamilyWordArb },
    { weight: 2, arbitrary: stopWordArb },
    { weight: 2, arbitrary: trickyUnicodeWordArb },
    {
      weight: 2,
      arbitrary: fc
        .array(
          fc.oneof(
            { weight: 4, arbitrary: fc.string({ unit: asciiAlnumCharArb, minLength: 1, maxLength: 5 }) },
            { weight: 2, arbitrary: stopWordArb },
            { weight: 1, arbitrary: fc.constantFrom(...TRICKY_LOWERCASE_CHARS) },
          ),
          { minLength: 1, maxLength: 3 },
        )
        .chain((parts) =>
          fc.constantFrom(...INTERNAL_PUNCT_CHARS).map((sep) => parts.join(sep)),
        ),
    },
    { weight: 1, arbitrary: fc.constantFrom('---', '...', 'a-b', 'e-mail', 'state-of-the-art') },
  )
  .filter((word) => word.length > 0 && !/[\s"()~]/.test(word) && !QUERY_KEYWORDS.has(word));

export const nonEmptyQuerySafeWordArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 4, arbitrary: stemFamilyWordArb },
  { weight: 2, arbitrary: stopWordArb },
  { weight: 2, arbitrary: trickyUnicodeWordArb },
  {
    weight: 2,
    arbitrary: fc
      .tuple(
        fc.oneof(stemFamilyWordArb, stopWordArb, trickyUnicodeWordArb),
        fc.constantFrom(...INTERNAL_PUNCT_CHARS),
        fc.oneof(stemFamilyWordArb, stopWordArb),
      )
      .map(([a, sep, b]) => `${a}${sep}${b}`),
  },
);
