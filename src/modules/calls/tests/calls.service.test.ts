import { beforeEach, describe, expect, test } from '@jest/globals';
import { describeCall, logCall, requireCallParties, type FinishedCall } from '../calls.service.js';
import * as chatService from '../../chat/chat.service.js';
import { ids, principal } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../../chat/chat.service.js', () => ({
  ...jest.requireActual<typeof chatService>('../../chat/chat.service.js'),
  requireMembership: jest.fn(), sendMessage: jest.fn(), markReceipt: jest.fn(),
}));
const chat = jest.mocked(chatService);
beforeEach(() => { jest.resetAllMocks(); });

const peer = principal({ id: ids.peer, displayName: 'Peer' });
const membership = (user = peer, isGroup = false) =>
  chat.requireMembership.mockResolvedValue({ me: { user: principal(), conversation: { name: isGroup ? 'Team' : null } }, others: [{ user }], isGroup } as never);

describe('requireCallParties', () => {
  test('returns the user, the others and the name of a group', async () => {
    membership();
    await expect(requireCallParties(ids.user, ids.conversation)).resolves.toEqual({ me: principal(), others: [peer], groupName: null });
    membership(peer, true);
    await expect(requireCallParties(ids.user, ids.conversation)).resolves.toMatchObject({ others: [peer], groupName: 'Team' });
  });

  test('refuses when nobody can be called', async () => {
    membership({ ...peer, isActive: false }, true);
    await expect(requireCallParties(ids.user, ids.conversation)).rejects.toMatchObject({ status: 409, message: 'Nobody in this group is available for calls.' });
    membership({ ...peer, chatEnabled: false });
    await expect(requireCallParties(ids.user, ids.conversation)).rejects.toMatchObject({ status: 409, code: 'PEER_UNAVAILABLE' });
  });
});

test.each([
  [{ video: false, outcome: 'answered', seconds: 125 }, '📞 Voice call · 2:05'],
  [{ video: true, outcome: 'answered', seconds: 3 }, '📹 Video call · 0:03'],
  [{ video: false, outcome: 'missed', seconds: 0 }, '📞 Missed voice call'],
  [{ video: true, outcome: 'declined', seconds: 0 }, '📹 Video call declined'],
  [{ video: true, outcome: 'missed', seconds: 0, isGroup: true }, '📹 Missed group video call'],
  [{ video: false, outcome: 'answered', seconds: 61, isGroup: true }, '📞 Group voice call · 1:01'],
] as const)('describeCall(%j) is %s', (call, text) => {
  expect(describeCall({ isGroup: false, ...call })).toBe(text);
});

test('logCall stores the call once, and leaves it unread only for people who missed it', async () => {
  chat.sendMessage.mockResolvedValue({ message: { id: ids.message }, recipientIds: [ids.peer, ids.client] } as never);
  const call: FinishedCall = {
    id: ids.client, conversationId: ids.conversation, callerId: ids.user, informedIds: [ids.user], isGroup: false, video: false, outcome: 'missed', seconds: 0,
  };
  await expect(logCall(call)).resolves.toEqual({ message: { id: ids.message }, recipientIds: [ids.peer, ids.client] });
  expect(chat.sendMessage).toHaveBeenCalledWith(ids.user, { conversationId: ids.conversation, clientId: ids.client, body: '📞 Missed voice call' });
  expect(chat.markReceipt).not.toHaveBeenCalled();
  await logCall({ ...call, outcome: 'answered', informedIds: [ids.user, ids.peer] });
  expect(chat.markReceipt).toHaveBeenCalledTimes(1);
  expect(chat.markReceipt).toHaveBeenCalledWith(ids.peer, { conversationId: ids.conversation, messageId: ids.message }, true);
});
