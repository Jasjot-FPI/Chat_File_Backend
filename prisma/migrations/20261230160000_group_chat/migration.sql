-- Groups are conversations with a name and without a direct key. Existing conversations do not change.
ALTER TABLE "Conversation" ALTER COLUMN "directKey" DROP NOT NULL;
ALTER TABLE "Conversation" ADD COLUMN "name" TEXT;

ALTER TABLE "ConversationMember" ADD COLUMN "isAdmin" BOOLEAN NOT NULL DEFAULT false;
