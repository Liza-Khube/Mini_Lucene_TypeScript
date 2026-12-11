import { describe, test, expect } from 'vitest';
import { stem } from '../../../../src/domain/text-analyzer/public-api.js';

type Case = [input: string, expected: string];
type RuleCase = [suffix: string, input: string, expected: string];

describe('Domain TextAnalyzer PorterStemmer', () => {
  describe('step 1a: plurals (sses, ies, ss, s)', () => {
    test.each<Case>([
      ['caresses', 'caress'],
      ['ponies', 'poni'],
      ['ties', 'ti'],
      ['caress', 'caress'],
      ['cats', 'cat'],
    ])('should stem %s to %s', (input, expected) => {
      expect(stem(input)).toBe(expected);
    });
  });

  describe('step 1b: -eed, -ed, -ing', () => {
    test.each<Case>([
      ['feed', 'feed'],
      ['agreed', 'agre'],
      ['plastered', 'plaster'],
      ['bled', 'bled'],
      ['motoring', 'motor'],
      ['sing', 'sing'],
    ])('should remove suffix: %s → %s', (input, expected) => {
      expect(stem(input)).toBe(expected);
    });

    test.each<Case>([
      ['conflated', 'conflat'],
      ['troubled', 'troubl'],
      ['sized', 'size'],
      ['filing', 'file'],
    ])('should restore terminal e: %s → %s', (input, expected) => {
      expect(stem(input)).toBe(expected);
    });

    test.each<Case>([
      ['hopping', 'hop'],
      ['tanned', 'tan'],
      ['running', 'run'],
      ['falling', 'fall'],
      ['hissing', 'hiss'],
      ['fizzed', 'fizz'],
      ['failing', 'fail'],
    ])('should handle double consonant: %s → %s', (input, expected) => {
      expect(stem(input)).toBe(expected);
    });
  });

  describe('step 1c: y → i', () => {
    test.each<Case>([
      ['happy', 'happi'],
      ['sky', 'sky'],
    ])('should stem %s to %s', (input, expected) => {
      expect(stem(input)).toBe(expected);
    });
  });

  describe('step 2: double suffixes', () => {
    test.each<Case>([
      ['relational', 'relat'],
      ['conditional', 'condit'],
      ['rational', 'ration'],
      ['valenci', 'valenc'],
      ['hesitanci', 'hesit'],
      ['digitizer', 'digit'],
      ['conformabli', 'conform'],
      ['radicalli', 'radic'],
      ['differentli', 'differ'],
      ['vileli', 'vile'],
      ['analogousli', 'analog'],
      ['vietnamization', 'vietnam'],
      ['predication', 'predic'],
      ['operator', 'oper'],
      ['feudalism', 'feudal'],
      ['decisiveness', 'decis'],
      ['hopefulness', 'hope'],
      ['callousness', 'callous'],
      ['formaliti', 'formal'],
      ['sensitiviti', 'sensit'],
      ['sensibiliti', 'sensibl'],
    ])('should stem %s to %s', (input, expected) => {
      expect(stem(input)).toBe(expected);
    });

    // Equivalent survivors in Porter rules (verified against voc.txt and synthetic bases):
    // - ['fulness', '']: Step 2 fires only when measure(base) > 0, producing base+'ful'; Step 3 always strips 'ful' when measure(base) > 0.
    test.each<Case>([
      ['operational', 'oper'], // Step 2 ational->ate (operate -> Step 4 oper); without it: tional->tion -> operat
      ['realization', 'realiz'], // Step 2 ization->ize (realize, m(real)=1 so Step 4 keeps it -> Step 5a realiz)
      ['nationalism', 'nation'], // Step 2 alism->al (national -> Step 4 nation); without it: Step 4 ism -> national
      ['talkativeness', 'talk'], // Step 2 iveness->ive (talkative -> Step 3 ative->''); without it: Step 3 ness -> Step 4 ive -> talkat
      ['realizer', 'realiz'], // Step 2 izer->ize (realize, m(real)=1 -> Step 5a realiz); if replacement were '', gives 'real'
    ])('rule-distinguishing stems: %s -> %s', (input, expected) => {
      expect(stem(input)).toBe(expected);
    });
  });

  describe('step 3: -icate, -ative, -alize, -iciti, -ical, -ful, -ness', () => {
    test.each<Case>([
      ['triplicate', 'triplic'],
      ['formative', 'form'],
      ['formalize', 'formal'],
      ['electriciti', 'electr'],
      ['electrical', 'electr'],
      ['hopeful', 'hope'],
      ['goodness', 'good'],
    ])('should stem %s to %s', (input, expected) => {
      expect(stem(input)).toBe(expected);
    });
  });

  describe('step 4: suffix removal when m > 1', () => {
    test.each<RuleCase>([
      ['al', 'revival', 'reviv'],
      ['ance', 'allowance', 'allow'],
      ['ence', 'inference', 'infer'],
      ['er', 'airliner', 'airlin'],
      ['ic', 'gyroscopic', 'gyroscop'],
      ['able', 'adjustable', 'adjust'],
      ['ible', 'defensible', 'defens'],
      ['ant', 'irritant', 'irrit'],
      ['ement', 'replacement', 'replac'],
      ['ement', 'disagreement', 'disagr'],
      ['ment', 'adjustment', 'adjust'],
      ['ent', 'dependent', 'depend'],
      ['ion', 'adoption', 'adopt'],
      ['ou', 'homologou', 'homolog'],
      ['ism', 'communism', 'commun'],
      ['ate', 'activate', 'activ'],
      ['iti', 'angulariti', 'angular'],
      ['ous', 'dangerously', 'danger'],
      ['ive', 'effective', 'effect'],
      ['ize', 'bowdlerize', 'bowdler'],
    ])('should remove -%s: %s → %s', (_suffix, input, expected) => {
      expect(stem(input)).toBe(expected);
    });

    test('should not remove suffix if stem m ≤ 1', () => {
      expect(stem('feudalism')).toBe('feudal');
      expect(stem('callousness')).toBe('callous');
    });
  });

  describe('step 5: terminal e and double l', () => {
    test.each<Case>([
      ['probate', 'probat'],
      ['rate', 'rate'],
      ['cease', 'ceas'],
      ['controll', 'control'],
      ['roll', 'roll'],
    ])('should stem %s to %s', (input, expected) => {
      expect(stem(input)).toBe(expected);
    });
  });

  describe('words that do not change', () => {
    test.each(['cat', 'fox', 'brown', 'pillow', 'soup', 'year', 'dilemma', 'caress'])(
      'should leave "%s" unchanged',
      (word) => {
        expect(stem(word)).toBe(word);
      },
    );
  });

  describe('short words and edge cases', () => {
    test('should keep empty string unchanged', () => {
      expect(stem('')).toBe('');
    });

    test.each(['a', 'i', 'is', 'be', 'at', 'to', 'by'])(
      'should leave word with length ≤ 2 ("%s") unchanged',
      (word) => {
        expect(stem(word)).toBe(word);
      },
    );

    test.each(['2024', '42', '007', '1'])(
      'should leave purely numeric token "%s" unchanged',
      (word) => {
        expect(stem(word)).toBe(word);
      },
    );

    test.each([
      { word: 'aed', expected: 'a' },
      { word: 'oing', expected: 'o' },
    ])(
      'should keep the one-letter base of "$word" after removing -ed or -ing',
      ({ word, expected }) => {
        expect(stem(word)).toBe(expected);
      },
    );

    test.each<Case>([
      ['abc123', 'abc123'],
      ['3d', '3d'],
      ['mp3ing', 'mp3ing'],
      ['h264ed', 'h264ed'],
      ['b2bing', 'b2bing'],
      ['win32ing', 'win32'],
      ['c4ating', 'c4ate'],
      ['b2bational', 'b2bation'],
    ])('should treat digits as consonants like the reference algorithm: %s → %s', (input, expected) => {
      expect(stem(input)).toBe(expected);
    });

    test('should not throw or lengthen very long word', () => {
      const word = 'a'.repeat(10_000);
      expect(stem(word).length).toBeLessThanOrEqual(word.length);
    });

    test('should handle words consisting only of vowels or consonants', () => {
      expect(() => stem('aeiou')).not.toThrow();
      expect(() => stem('bcdfg')).not.toThrow();
      expect(stem('aeiou').length).toBeLessThanOrEqual(5);
      expect(stem('bcdfg').length).toBeLessThanOrEqual(5);
    });
  });

  describe('same root for different word forms', () => {
    test.each([
      [['run', 'runs', 'running']],
      [['cat', 'cats']],
      [['connect', 'connected', 'connecting', 'connection', 'connections']],
      [['generalize', 'generalization', 'generalizations']],
    ])('should reduce %j to the same stem', (forms) => {
      const roots = new Set(forms.map(stem));
      expect(roots.size).toBe(1);
    });
  });
});
