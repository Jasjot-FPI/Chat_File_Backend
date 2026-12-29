ALTER TYPE "Role" RENAME TO "LegacyRole";

CREATE TYPE "Role" AS ENUM ('SUPER_ADMIN', 'USER');

ALTER TABLE "User" ADD COLUMN "chatEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "fileManagerEnabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "User" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "User"
  ALTER COLUMN "role" TYPE "Role"
  USING (
    CASE "role"::TEXT
      WHEN 'SUPER_ADMIN' THEN 'SUPER_ADMIN'::"Role"
      ELSE 'USER'::"Role"
    END
  );
ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'USER';

-- No column uses the old enum any more; leaving it behind would show up as schema drift.
DROP TYPE "LegacyRole";
