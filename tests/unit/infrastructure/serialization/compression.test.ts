import { describe, expect, test } from 'vitest';
import {
  BinaryWriter,
  MAX_VARINT_BYTES,
  MalformedDataError,
  crc32,
  decodeSortedIntegers,
  decodeVarint,
  deltaDecode,
  deltaEncode,
  encodeSortedIntegers,
  encodeVarint,
} from '../../../../src/infrastructure/serialization/public-api.js';

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

const bytesOf = (...values: number[]): Uint8Array => Uint8Array.from(values);

const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('Infrastructure Compression', () => {
  describe('constants', () => {
    test('should limit a varint to 8 bytes (enough for Number.MAX_SAFE_INTEGER)', () => {
      expect(MAX_VARINT_BYTES).toBe(8);
    });
  });

  describe('encodeVarint', () => {
    test.each([
      { value: 0, expected: [0x00] },
      { value: 1, expected: [0x01] },
      { value: 5, expected: [0x05] },
      { value: 127, expected: [0x7f] },
      { value: 128, expected: [0x80, 0x01] },
      { value: 129, expected: [0x81, 0x01] },
      { value: 300, expected: [0xac, 0x02] },
      { value: 16_383, expected: [0xff, 0x7f] },
      { value: 16_384, expected: [0x80, 0x80, 0x01] },
      { value: 2_097_151, expected: [0xff, 0xff, 0x7f] },
      { value: 2_097_152, expected: [0x80, 0x80, 0x80, 0x01] },
    ])('should encode $value as $expected (7-bit groups, low group first)', ({ value, expected }) => {
      expect([...encodeVarint(value)]).toStrictEqual(expected);
    });

    test.each([
      { name: '2^31 - 1', value: 2 ** 31 - 1, expected: [0xff, 0xff, 0xff, 0xff, 0x07] },
      { name: '2^31', value: 2 ** 31, expected: [0x80, 0x80, 0x80, 0x80, 0x08] },
      { name: '2^32 - 1', value: 2 ** 32 - 1, expected: [0xff, 0xff, 0xff, 0xff, 0x0f] },
      { name: '2^32', value: 2 ** 32, expected: [0x80, 0x80, 0x80, 0x80, 0x10] },
      {
        name: '2^49',
        value: 2 ** 49,
        expected: [0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01],
      },
      {
        name: 'Number.MAX_SAFE_INTEGER',
        value: MAX_SAFE,
        expected: [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0f],
      },
    ])('should encode the 32-bit / 53-bit boundary $name without bitwise overflow', ({ value, expected }) => {
      expect([...encodeVarint(value)]).toStrictEqual(expected);
    });

    test.each([
      { value: 0, length: 1 },
      { value: 127, length: 1 },
      { value: 128, length: 2 },
      { value: 16_383, length: 2 },
      { value: 16_384, length: 3 },
      { value: 2 ** 28 - 1, length: 4 },
      { value: 2 ** 28, length: 5 },
      { value: 2 ** 35, length: 6 },
      { value: 2 ** 42, length: 7 },
      { value: MAX_SAFE, length: MAX_VARINT_BYTES },
    ])('should use $length byte(s) for $value', ({ value, length }) => {
      expect(encodeVarint(value)).toHaveLength(length);
    });

    test('should set the continuation bit on every byte except the last one', () => {
      const bytes = [...encodeVarint(2 ** 40 + 12_345)];

      expect(bytes.slice(0, -1).every((b) => b >= 0x80)).toBe(true);
      expect(bytes.at(-1)!).toBeLessThan(0x80);
    });

    test('should encode -0 as 0', () => {
      expect([...encodeVarint(-0)]).toStrictEqual([0x00]);
    });

    test.each([
      { name: 'negative', value: -1 },
      { name: 'fractional', value: 1.5 },
      { name: 'NaN', value: Number.NaN },
      { name: 'positive Infinity', value: Number.POSITIVE_INFINITY },
      { name: 'negative Infinity', value: Number.NEGATIVE_INFINITY },
      { name: 'unsafe integer 2^53', value: 2 ** 53 },
    ])('should throw RangeError for a $name value', ({ value }) => {
      expect(() => encodeVarint(value)).toThrow(RangeError);
      expect(() => encodeVarint(value)).toThrow(
        `Varint value must be a non-negative safe integer, got ${value}`,
      );
    });

    test('should return a fresh Uint8Array on every call', () => {
      const first = encodeVarint(300);
      first[0] = 0;

      expect(encodeVarint(300)).toBeInstanceOf(Uint8Array);
      expect([...encodeVarint(300)]).toStrictEqual([0xac, 0x02]);
    });
  });

  describe('decodeVarint', () => {
    test.each([
      { bytes: [0x00], value: 0 },
      { bytes: [0x7f], value: 127 },
      { bytes: [0x80, 0x01], value: 128 },
      { bytes: [0xac, 0x02], value: 300 },
      { bytes: [0x80, 0x80, 0x01], value: 16_384 },
      { bytes: [0xff, 0xff, 0xff, 0xff, 0x0f], value: 2 ** 32 - 1 },
      { bytes: [0x80, 0x80, 0x80, 0x80, 0x10], value: 2 ** 32 },
      { bytes: [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0f], value: MAX_SAFE },
    ])('should decode $bytes as $value and point past the last byte', ({ bytes, value }) => {
      expect(decodeVarint(bytesOf(...bytes))).toStrictEqual({ value, nextOffset: bytes.length });
    });

    test('should start reading at the given offset', () => {
      const bytes = bytesOf(0x05, 0xac, 0x02, 0x07);

      expect(decodeVarint(bytes, 1)).toStrictEqual({ value: 300, nextOffset: 3 });
      expect(decodeVarint(bytes, 3)).toStrictEqual({ value: 7, nextOffset: 4 });
    });

    test('should ignore bytes after the end of the varint', () => {
      expect(decodeVarint(bytesOf(0x01, 0xff, 0xff))).toStrictEqual({ value: 1, nextOffset: 1 });
    });

    test('should read sequential varints by chaining nextOffset', () => {
      const bytes = bytesOf(...encodeVarint(1), ...encodeVarint(128), ...encodeVarint(2 ** 32));
      const values: number[] = [];

      let offset = 0;
      while (offset < bytes.length) {
        const { value, nextOffset } = decodeVarint(bytes, offset);
        values.push(value);
        offset = nextOffset;
      }

      expect(values).toStrictEqual([1, 128, 2 ** 32]);
    });

    test('should respect the byteOffset of a subarray view', () => {
      const buffer = bytesOf(0xff, 0xff, 0xac, 0x02);
      const view = buffer.subarray(2);

      expect(decodeVarint(view)).toStrictEqual({ value: 300, nextOffset: 2 });
    });

    test.each([
      { name: 'empty input', bytes: [], offset: 0 },
      { name: 'a lone continuation byte', bytes: [0x80], offset: 0 },
      { name: 'unfinished multi-byte varint', bytes: [0xff, 0xff], offset: 0 },
      { name: 'offset at the end of input', bytes: [0x01], offset: 1 },
      { name: 'unfinished varint after an offset', bytes: [0x01, 0x80], offset: 1 },
      {
        name: 'input that ends after MAX_VARINT_BYTES - 1 continuation bytes',
        bytes: Array<number>(MAX_VARINT_BYTES - 1).fill(0xff),
        offset: 0,
      },
    ])('should throw MalformedDataError for $name', ({ bytes, offset }) => {
      expect(() => decodeVarint(bytesOf(...bytes), offset)).toThrow(MalformedDataError);
      expect(() => decodeVarint(bytesOf(...bytes), offset)).toThrow(
        `Truncated varint at offset ${offset}`,
      );
    });

    test.each([
      { name: 'zero with a redundant byte', bytes: [0x80, 0x00] },
      { name: 'one with a redundant byte', bytes: [0x81, 0x00] },
      { name: 'two redundant bytes', bytes: [0x81, 0x80, 0x00] },
    ])('should reject a non-canonical (over-long) encoding: $name', ({ bytes }) => {
      expect(() => decodeVarint(bytesOf(...bytes))).toThrow(MalformedDataError);
      expect(() => decodeVarint(bytesOf(...bytes))).toThrow('Non-canonical varint at offset 0');
    });

    test('should reject a varint longer than MAX_VARINT_BYTES', () => {
      const bytes = bytesOf(0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01);

      expect(() => decodeVarint(bytes)).toThrow(MalformedDataError);
      expect(() => decodeVarint(bytes)).toThrow('Varint at offset 0 is longer than 8 bytes');
    });

    test.each([
      { name: '2^53', bytes: [0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10] },
      { name: 'the largest 8-byte value', bytes: [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f] },
    ])('should reject a value above Number.MAX_SAFE_INTEGER ($name)', ({ bytes }) => {
      expect(() => decodeVarint(bytesOf(...bytes))).toThrow(MalformedDataError);
      expect(() => decodeVarint(bytesOf(...bytes))).toThrow(
        'Varint at offset 0 exceeds Number.MAX_SAFE_INTEGER',
      );
    });

    test('should report the offset where the faulty varint starts', () => {
      expect(() => decodeVarint(bytesOf(0x01, 0x02, 0x80, 0x00), 2)).toThrow(
        'Non-canonical varint at offset 2',
      );
    });

    test.each([
      { name: 'negative', offset: -1 },
      { name: 'fractional', offset: 0.5 },
      { name: 'NaN', offset: Number.NaN },
      { name: 'past the end', offset: 3 },
    ])('should throw RangeError for a $name offset', ({ offset }) => {
      expect(() => decodeVarint(bytesOf(0x01, 0x02), offset)).toThrow(RangeError);
      expect(() => decodeVarint(bytesOf(0x01, 0x02), offset)).toThrow(
        `Offset must be an integer in [0, 2], got ${offset}`,
      );
    });
  });

  describe('BinaryWriter.writeVarint', () => {
    test.each([
      { value: 0, expected: [0x00] },
      { value: 300, expected: [0xac, 0x02] },
      { value: MAX_SAFE, expected: [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0f] },
    ])('should append $value as $expected after the bytes already written', ({ value, expected }) => {
      const writer = new BinaryWriter();
      writer.writeByte(0x2a);

      writer.writeVarint(value);

      expect([...writer.view()]).toStrictEqual([0x2a, ...expected]);
    });

    test.each([
      { name: 'negative', value: -1 },
      { name: 'fractional', value: 1.5 },
      { name: 'NaN', value: Number.NaN },
      { name: 'unsafe integer 2^53', value: 2 ** 53 },
    ])('should throw RangeError for a $name value and write nothing', ({ value }) => {
      const writer = new BinaryWriter();
      writer.writeByte(0x2a);

      expect(() => writer.writeVarint(value)).toThrow(RangeError);
      expect(() => writer.writeVarint(value)).toThrow(
        `Varint value must be a non-negative safe integer, got ${value}`,
      );
      expect([...writer.view()]).toStrictEqual([0x2a]);
    });
  });

  describe('BinaryWriter buffer growth', () => {
    test('should keep a byte written by writeByte when the buffer is full', () => {
      const writer = new BinaryWriter();
      const filled = Array<number>(256).fill(0x11);
      writer.writeBytes(filled);

      writer.writeByte(0x2a);

      expect([...writer.toUint8Array()]).toStrictEqual([...filled, 0x2a]);
    });

    test('should keep all four bytes written by writeUint32LE across the end of the buffer', () => {
      const writer = new BinaryWriter();
      const filled = Array<number>(254).fill(0x11);
      writer.writeBytes(filled);

      writer.writeUint32LE(0x01020304);

      expect([...writer.toUint8Array()]).toStrictEqual([...filled, 0x04, 0x03, 0x02, 0x01]);
    });
  });

  describe('deltaEncode', () => {
    test.each([
      { values: [], expected: [] },
      { values: [0], expected: [0] },
      { values: [5], expected: [5] },
      { values: [0, 1, 2, 3], expected: [0, 1, 1, 1] },
      { values: [3, 7, 8, 20], expected: [3, 4, 1, 12] },
      { values: [100, 1000, 1001], expected: [100, 900, 1] },
      { values: [0, MAX_SAFE], expected: [0, MAX_SAFE] },
    ])('should turn $values into the gaps $expected', ({ values, expected }) => {
      expect(deltaEncode(values)).toStrictEqual(expected);
    });

    test.each([
      { name: 'a duplicate', values: [3, 3], message: 'Values must be strictly ascending: 3 at index 1 follows 3' },
      { name: 'a descending pair', values: [1, 5, 2], message: 'Values must be strictly ascending: 2 at index 2 follows 5' },
    ])('should throw RangeError for $name', ({ values, message }) => {
      expect(() => deltaEncode(values)).toThrow(RangeError);
      expect(() => deltaEncode(values)).toThrow(message);
    });

    test.each([
      { name: 'negative', values: [-1], index: 0, value: -1 },
      { name: 'fractional', values: [1, 1.5], index: 1, value: 1.5 },
      { name: 'NaN', values: [Number.NaN], index: 0, value: Number.NaN },
      { name: 'Infinity', values: [1, Number.POSITIVE_INFINITY], index: 1, value: Number.POSITIVE_INFINITY },
      { name: 'unsafe', values: [2 ** 53], index: 0, value: 2 ** 53 },
    ])('should throw RangeError for a $name value', ({ values, index, value }) => {
      expect(() => deltaEncode(values)).toThrow(RangeError);
      expect(() => deltaEncode(values)).toThrow(
        `Value at index ${index} must be a non-negative safe integer, got ${value}`,
      );
    });

    test('should not mutate the input array', () => {
      const values = Object.freeze([2, 4, 9]);

      expect(deltaEncode(values)).toStrictEqual([2, 2, 5]);
      expect(values).toStrictEqual([2, 4, 9]);
    });
  });

  describe('deltaDecode', () => {
    test.each([
      { gaps: [], expected: [] },
      { gaps: [0], expected: [0] },
      { gaps: [7], expected: [7] },
      { gaps: [0, 1, 1, 1], expected: [0, 1, 2, 3] },
      { gaps: [3, 4, 1, 12], expected: [3, 7, 8, 20] },
      { gaps: [0, MAX_SAFE], expected: [0, MAX_SAFE] },
    ])('should turn the gaps $gaps back into $expected', ({ gaps, expected }) => {
      expect(deltaDecode(gaps)).toStrictEqual(expected);
    });

    test.each([
      [[]],
      [[0]],
      [[1, 2, 3]],
      [[5, 130, 131, 10_000, 2 ** 32, 2 ** 32 + 1]],
    ])('should invert deltaEncode for %j', (values) => {
      expect(deltaDecode(deltaEncode(values))).toStrictEqual(values);
    });

    test('should throw RangeError for a zero gap after the first value (duplicates are not allowed)', () => {
      expect(() => deltaDecode([1, 0])).toThrow(RangeError);
      expect(() => deltaDecode([1, 0])).toThrow('Gap at index 1 must be a positive safe integer, got 0');
    });

    test.each([
      { name: 'negative first', gaps: [-1], index: 0, value: -1 },
      { name: 'fractional', gaps: [1, 0.5], index: 1, value: 0.5 },
      { name: 'NaN', gaps: [Number.NaN], index: 0, value: Number.NaN },
    ])('should throw RangeError for a $name gap', ({ gaps, index, value }) => {
      expect(() => deltaDecode(gaps)).toThrow(RangeError);
      expect(() => deltaDecode(gaps)).toThrow(
        index === 0
          ? `Gap at index 0 must be a non-negative safe integer, got ${value}`
          : `Gap at index ${index} must be a positive safe integer, got ${value}`,
      );
    });

    test('should throw RangeError when the running sum exceeds Number.MAX_SAFE_INTEGER', () => {
      expect(() => deltaDecode([MAX_SAFE, 1])).toThrow(RangeError);
      expect(() => deltaDecode([MAX_SAFE, 1])).toThrow(
        'Decoded value at index 1 exceeds Number.MAX_SAFE_INTEGER',
      );
    });

    test('should not mutate the input array', () => {
      const gaps = Object.freeze([2, 2, 5]);

      expect(deltaDecode(gaps)).toStrictEqual([2, 4, 9]);
      expect(gaps).toStrictEqual([2, 2, 5]);
    });
  });

  describe('encodeSortedIntegers (delta + varint)', () => {
    test('should encode an empty sequence as zero bytes', () => {
      expect(encodeSortedIntegers([])).toHaveLength(0);
    });

    test.each([
      { values: [0], expected: [0x00] },
      { values: [1, 128, 130], expected: [0x01, 0x7f, 0x02] },
      { values: [1000, 1001, 1002], expected: [0xe8, 0x07, 0x01, 0x01] },
      { values: [2 ** 32, 2 ** 32 + 1], expected: [0x80, 0x80, 0x80, 0x80, 0x10, 0x01] },
    ])('should write the varint gaps of $values as $expected', ({ values, expected }) => {
      expect([...encodeSortedIntegers(values)]).toStrictEqual(expected);
    });

    test('should be much smaller than plain varints for dense large values', () => {
      const values = Array.from({ length: 100 }, (_, i) => 1_000_000 + i);
      const plainLength = values.reduce((sum, v) => sum + encodeVarint(v).length, 0);

      const encoded = encodeSortedIntegers(values);

      expect(plainLength).toBe(300);
      expect(encoded).toHaveLength(3 + 99);
    });

    test('should reject unsorted input like deltaEncode', () => {
      expect(() => encodeSortedIntegers([5, 2])).toThrow(RangeError);
      expect(() => encodeSortedIntegers([-1])).toThrow(RangeError);
    });
  });

  describe('decodeSortedIntegers', () => {
    test('should decode zero bytes as an empty sequence', () => {
      expect(decodeSortedIntegers(new Uint8Array(0))).toStrictEqual([]);
    });

    test.each([
      [[0]],
      [[1, 128, 130]],
      [[0, 1, 2, 3, 4, 5]],
      [[127, 128, 16_383, 16_384, 2 ** 31, 2 ** 32, MAX_SAFE]],
    ])('should invert encodeSortedIntegers for %j', (values) => {
      expect(decodeSortedIntegers(encodeSortedIntegers(values))).toStrictEqual(values);
    });

    test('should reject a zero gap (duplicate value) with MalformedDataError', () => {
      expect(() => decodeSortedIntegers(bytesOf(0x01, 0x00))).toThrow(MalformedDataError);
      expect(() => decodeSortedIntegers(bytesOf(0x01, 0x00))).toThrow(
        'Non-ascending value at index 1 (gap 0)',
      );
    });

    test('should reject a truncated trailing varint with MalformedDataError', () => {
      expect(() => decodeSortedIntegers(bytesOf(0x01, 0x80))).toThrow(MalformedDataError);
      expect(() => decodeSortedIntegers(bytesOf(0x01, 0x80))).toThrow('Truncated varint at offset 1');
    });

    test('should reject a running sum above Number.MAX_SAFE_INTEGER with MalformedDataError', () => {
      const bytes = bytesOf(...encodeVarint(MAX_SAFE), 0x01);

      expect(() => decodeSortedIntegers(bytes)).toThrow(MalformedDataError);
      expect(() => decodeSortedIntegers(bytes)).toThrow(
        'Decoded value at index 1 exceeds Number.MAX_SAFE_INTEGER',
      );
    });
  });

  describe('crc32', () => {
    test.each([
      { name: 'empty input', input: '', expected: 0x00000000 },
      { name: '"a"', input: 'a', expected: 0xe8b7be43 },
      { name: 'the standard check string "123456789"', input: '123456789', expected: 0xcbf43926 },
      {
        name: 'the pangram',
        input: 'The quick brown fox jumps over the lazy dog',
        expected: 0x414fa339,
      },
    ])('should return the reference IEEE CRC-32 for $name', ({ input, expected }) => {
      expect(crc32(ascii(input))).toBe(expected);
    });

    test('should return an unsigned 32-bit integer', () => {
      const value = crc32(ascii('123456789'));

      expect(value).toBeGreaterThan(2 ** 31);
      expect(value).toBeLessThan(2 ** 32);
      expect(Number.isInteger(value)).toBe(true);
    });

    test('should change when any single byte changes', () => {
      const original = ascii('mini lucene index');
      const reference = crc32(original);

      for (let i = 0; i < original.length; i += 1) {
        const corrupted = Uint8Array.from(original);
        corrupted[i] = corrupted[i]! ^ 0x01;

        expect(crc32(corrupted)).not.toBe(reference);
      }
    });

    test('should only read the bytes of a subarray view', () => {
      const buffer = bytesOf(0xff, ...ascii('123456789'), 0xff);

      expect(crc32(buffer.subarray(1, 10))).toBe(0xcbf43926);
    });
  });
});
