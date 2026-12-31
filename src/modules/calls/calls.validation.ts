import { z } from 'zod';

const call = { callId: z.uuid() };

/** Payloads of the Socket.IO events. */
export const startCallEvent = z.object({ conversationId: z.uuid(), video: z.boolean() }).strict();
export const callEvent = z.object(call).strict();

/** What two browsers exchange to connect to each other (WebRTC). */
export const signalEvent = z.object({
  ...call,
  to: z.uuid(),
  signal: z.union([
    z.object({
      description: z.object({ type: z.enum(['offer', 'answer']), sdp: z.string().max(50_000) }).strict(),
    }).strict(),
    z.object({
      candidate: z.object({
        candidate: z.string().max(2000),
        sdpMid: z.string().max(100).nullish(),
        sdpMLineIndex: z.number().int().min(0).nullish(),
        usernameFragment: z.string().max(300).nullish(),
      }).strict(),
    }).strict(),
  ]),
}).strict();
