/*
 * Test files use the global `jest` instead of importing it: SWC only moves jest.mock() above the
 * imports when it is called on the global.
 */
declare global {
  const jest: typeof import('@jest/globals').jest;
}

export {};
