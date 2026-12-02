import { MalformedDataError } from './errors.js';
import { decodeVarint } from './varint.js';

export class BinaryReader {
  private static readonly decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  private offset: number;

  constructor(
    private readonly bytes: Uint8Array,
    start = 0,
  ) {
    this.offset = start;
  }

  get position(): number {
    return this.offset;
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  get isAtEnd(): boolean {
    return this.offset === this.bytes.length;
  }

  readVarint(): number {
    const { value, nextOffset } = decodeVarint(this.bytes, this.offset);
    this.offset = nextOffset;
    return value;
  }

  readVarints(count: number): number[] {
    const values: number[] = [];
    for (let i = 0; i < count; i += 1) {
      values.push(this.readVarint());
    }
    return values;
  }

  readBytes(length: number): Uint8Array {
    if (length > this.remaining) {
      throw new MalformedDataError(`Unexpected end of data at offset ${this.offset}`);
    }
    const bytes = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return bytes;
  }

  readString(): string {
    const length = this.readVarint();
    const start = this.offset;
    const bytes = this.readBytes(length);
    try {
      return BinaryReader.decoder.decode(bytes);
    } catch (error: unknown) {
      throw new MalformedDataError(`Invalid UTF-8 string at offset ${start}`, { cause: error });
    }
  }
}
