export type { DocId, ICursor, IDocumentInfo, IPosting, IToken } from './types.js';
export { toDocId } from './types.js';
export { DuplicateSourceError, InvalidTokenPositionError } from './errors.js';
export { InvertedIndex } from './inverted-index.js';
export { assertIndexConsistent, type IConsistencyView } from './consistency.js';
export { createArrayCursor, createEmptyCursor } from './cursor.js';
