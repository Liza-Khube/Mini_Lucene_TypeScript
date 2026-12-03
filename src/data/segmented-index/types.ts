import type { IToken } from '../inverted-index/public-api.js';
import type { LiveDocs } from './live-docs.js';
import type { Segment } from './segment.js';

declare const localDocIdBrand: unique symbol;

export type LocalDocId = number & { readonly [localDocIdBrand]: true };

export function toLocalDocId(value: number): LocalDocId {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`LocalDocId must be a non-negative integer, got ${value}`);
  }
  return value as LocalDocId;
}

export interface IIndexDocument {
  readonly source: string;
  readonly tokens: readonly IToken[];
}

export interface ISegmentDocument {
  readonly localDocId: LocalDocId;
  readonly source: string;
  readonly length: number;
}

export interface ISegmentPosting {
  readonly localDocId: LocalDocId;
  readonly positions: readonly number[];
}

export interface ISegmentEntry {
  readonly segment: Segment;
  readonly liveDocs: LiveDocs;
}

export interface ISegmentStats {
  readonly liveCount: number;
  readonly deletedCount: number;
}

export interface IMergeRange {
  readonly start: number;
  readonly end: number;
}
