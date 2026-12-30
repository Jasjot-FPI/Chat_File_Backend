import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { waitFor } from '../helpers/wait-for.js';

const listen = jest.fn((_port: number, ready: () => void) => { ready(); });
const close = jest.fn(async () => undefined);
const disconnect = jest.fn(async () => undefined);
const ensurePrivateStorage = jest.fn(async () => undefined);
let signals: Record<string, () => void>;

beforeEach(() => {
  signals = {};
  jest.resetModules();
  jest.doMock('node:http', () => ({ createServer: () => ({ listen }) }));
  jest.doMock('../../../src/app.js', () => ({ app: {} }));
  jest.doMock('../../../src/config/database.js', () => ({ prisma: { $disconnect: disconnect } }));
  jest.doMock('../../../src/config/storage.js', () => ({ ensurePrivateStorage }));
  jest.doMock('../../../src/modules/chat/chat.socket.js', () => ({ startRealtime: () => ({ close }) }));
  jest.spyOn(process, 'on').mockImplementation(((event: string, listener: () => void) => {
    signals[event] = listener;
    return process;
  }) as never);
});
afterEach(() => { jest.restoreAllMocks(); });

describe('server', () => {
  test.each(['SIGINT', 'SIGTERM'])('listens on the configured port and stops cleanly on %s', async (signal) => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await import('../../../src/server.js');
    await waitFor(() => signals.SIGTERM !== undefined);
    expect(listen).toHaveBeenCalledWith(4999, expect.any(Function));
    expect(log).toHaveBeenCalledWith('Backend listening on http://localhost:4999');

    signals[signal]!();
    await waitFor(() => exit.mock.calls.length > 0);
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(disconnect.mock.invocationCallOrder[0]!);
    expect(exit).toHaveBeenCalledWith(0);
  });

  test('sets a failing exit code when storage is unavailable', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const previous = process.exitCode;
    ensurePrivateStorage.mockRejectedValueOnce(new Error('read-only'));
    await import('../../../src/server.js');
    await waitFor(() => log.mock.calls.length > 0);
    const { exitCode } = process;
    process.exitCode = previous;
    expect(exitCode).toBe(1);
    expect(log).toHaveBeenCalledWith('Backend failed to start:', expect.any(Error));
    expect(listen).not.toHaveBeenCalled();
  });
});
