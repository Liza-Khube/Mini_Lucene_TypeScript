import { toDocId, type DocId } from '../../src/data/inverted-index/public-api.js';

export const ids = (...values: number[]): DocId[] => values.map((v) => toDocId(v));
export const idSet = (...values: number[]): Set<DocId> => new Set(values.map((v) => toDocId(v)));
