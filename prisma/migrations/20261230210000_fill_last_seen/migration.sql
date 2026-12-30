-- Last seen was not saved before. Start with the latest sign-in, session renewal or sent message of each user.
UPDATE "User" u SET "lastSeenAt" = GREATEST(
  (SELECT MAX(t."createdAt") FROM "RefreshToken" t WHERE t."userId" = u."id"),
  (SELECT MAX(m."createdAt") FROM "Message" m WHERE m."senderId" = u."id")
)
WHERE u."lastSeenAt" IS NULL;
