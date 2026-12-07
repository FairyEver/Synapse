-- Add document-scoped short codes to annotation comments.
ALTER TABLE "DriveAnnotationComment" ADD COLUMN "itemId" TEXT;
ALTER TABLE "DriveAnnotationComment" ADD COLUMN "shortCode" VARCHAR(8);

UPDATE "DriveAnnotationComment" AS c
SET "itemId" = t."itemId"
FROM "DriveAnnotationThread" AS t
WHERE c."threadId" = t."id";

DO $$
DECLARE
  row RECORD;
  alphabet CONSTANT TEXT := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  candidate TEXT;
  attempt INTEGER;
BEGIN
  FOR row IN
    SELECT "id", "itemId"
    FROM "DriveAnnotationComment"
    WHERE "shortCode" IS NULL
    ORDER BY "itemId", "threadId", "createdAt", "id"
  LOOP
    attempt := 0;
    LOOP
      candidate := '';
      FOR i IN 1..4 LOOP
        candidate := candidate || substr(alphabet, (1 + floor(random() * length(alphabet)))::int, 1);
      END LOOP;
      EXIT WHEN NOT EXISTS (
        SELECT 1
        FROM "DriveAnnotationComment"
        WHERE "itemId" = row."itemId" AND "shortCode" = candidate
      );
      attempt := attempt + 1;
      IF attempt >= 50 THEN
        RAISE EXCEPTION 'Unable to allocate shortCode for comment %', row."id";
      END IF;
    END LOOP;
    UPDATE "DriveAnnotationComment" SET "shortCode" = candidate WHERE "id" = row."id";
  END LOOP;
END $$;

ALTER TABLE "DriveAnnotationComment" ALTER COLUMN "itemId" SET NOT NULL;
ALTER TABLE "DriveAnnotationComment" ALTER COLUMN "shortCode" SET NOT NULL;

CREATE UNIQUE INDEX "DriveAnnotationComment_itemId_shortCode_key"
  ON "DriveAnnotationComment"("itemId", "shortCode");