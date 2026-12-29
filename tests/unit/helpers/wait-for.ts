/** Waits for a result instead of a fixed time; if it never comes, the Jest timeout fails the test. */
export async function waitFor(condition: () => boolean): Promise<void> {
  while (!condition()) await new Promise((resolve) => { setTimeout(resolve, 5); });
  // Let promise callbacks that follow the awaited step finish.
  await new Promise((resolve) => { setImmediate(resolve); });
}
