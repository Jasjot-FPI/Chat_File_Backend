-- Additive only: delivery receipts and idempotent message sends.
ALTER TABLE "ConversationMember" ADD COLUMN "lastDeliveredAt" TIMESTAMP(3);

ALTER TABLE "Message" ADD COLUMN "clientId" UUID;

CREATE UNIQUE INDEX "Message_senderId_clientId_key" ON "Message"("senderId", "clientId");
