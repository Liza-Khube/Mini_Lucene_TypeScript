import { MalformedDataError } from './errors.js';

export const MAX_VARINT_BYTES = 8;

const CONTINUATION_BIT = 0x80;
const PAYLOAD_MASK = 0x7f;
const GROUP_BASE = 0x80;

export interface IVarintDecodeResult {
  readonly value: number;
  readonly nextOffset: number;
}

function assertVarintValue(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Varint value must be a non-negative safe integer, got ${value}`);
  }
}

export function varintLength(value: number): number {
  assertVarintValue(value);
  let length = 1;
  let rest = value;
  while (rest >= GROUP_BASE) {
    rest = Math.floor(rest / GROUP_BASE);
    length += 1;
  }
  return length;
}

export function writeVarintAt(target: Uint8Array, offset: number, value: number): number {
  assertVarintValue(value);
  let position = offset;
  let rest = value;
  while (rest >= GROUP_BASE) {
    target[position] = (rest % GROUP_BASE) | CONTINUATION_BIT;
    rest = Math.floor(rest / GROUP_BASE);
    position += 1;
  }
  target[position] = rest;
  return position + 1;
}

export function encodeVarint(value: number): Uint8Array {
  const bytes = new Uint8Array(varintLength(value));
  writeVarintAt(bytes, 0, value);
  return bytes;
}

export function decodeVarint(bytes: Uint8Array, offset = 0): IVarintDecodeResult {
  if (!Number.isInteger(offset) || offset < 0 || offset > bytes.length) {
    throw new RangeError(`Offset must be an integer in [0, ${bytes.length}], got ${offset}`);
  }

  let value = 0;
  let multiplier = 1;
  for (let i = 0; i < MAX_VARINT_BYTES; i += 1) {
    const position = offset + i;
    if (position >= bytes.length) {
      throw new MalformedDataError(`Truncated varint at offset ${offset}`);
    }

    const byte = bytes[position]!;
    value += (byte & PAYLOAD_MASK) * multiplier;
    if (byte < CONTINUATION_BIT) {
      if (byte === 0 && i > 0) {
        throw new MalformedDataError(`Non-canonical varint at offset ${offset}`);
      }
      if (value > Number.MAX_SAFE_INTEGER) {
        throw new MalformedDataError(`Varint at offset ${offset} exceeds Number.MAX_SAFE_INTEGER`);
      }
      return { value, nextOffset: position + 1 };
    }
    multiplier *= GROUP_BASE;
  }

  throw new MalformedDataError(`Varint at offset ${offset} is longer than ${MAX_VARINT_BYTES} bytes`);
}
