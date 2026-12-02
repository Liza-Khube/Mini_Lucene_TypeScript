import { MAX_VARINT_BYTES, writeVarintAt } from './varint.js';

const INITIAL_CAPACITY = 256;
const UINT32_BYTES = 4;

export class BinaryWriter {
  private static readonly encoder = new TextEncoder();
  private buffer = new Uint8Array(INITIAL_CAPACITY);
  private length = 0;

  writeByte(byte: number): void {
    this.ensureCapacity(1);
    this.buffer[this.length] = byte;
    this.length += 1;
  }

  writeBytes(bytes: ArrayLike<number>): void {
    this.ensureCapacity(bytes.length);
    this.buffer.set(bytes, this.length);
    this.length += bytes.length;
  }

  writeVarint(value: number): void {
    this.ensureCapacity(MAX_VARINT_BYTES);
    this.length = writeVarintAt(this.buffer, this.length, value);
  }

  writeVarints(values: readonly number[]): void {
    for (const value of values) {
      this.writeVarint(value);
    }
  }

  writeString(text: string): void {
    const bytes = BinaryWriter.encoder.encode(text);
    this.writeVarint(bytes.length);
    this.writeBytes(bytes);
  }

  writeUint32LE(value: number): void {
    this.ensureCapacity(UINT32_BYTES);
    for (let i = 0; i < UINT32_BYTES; i += 1) {
      this.buffer[this.length + i] = (value >>> (8 * i)) & 0xff;
    }
    this.length += UINT32_BYTES;
  }

  view(): Uint8Array {
    return this.buffer.subarray(0, this.length);
  }

  toUint8Array(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }

  private ensureCapacity(extra: number): void {
    const required = this.length + extra;
    if (required <= this.buffer.length) {
      return;
    }

    let capacity = this.buffer.length * 2;
    while (capacity < required) {
      capacity *= 2;
    }
    const next = new Uint8Array(capacity);
    next.set(this.view());
    this.buffer = next;
  }
}
