-- This set was added with its number as the name.
WITH named AS (
    UPDATE "Product" SET "name" = 'Red London Telephone Box', "updatedAt" = NOW()
    WHERE "setNumber" = '21347' AND "name" = '21347'
    RETURNING "setNumber", "name"
)
INSERT INTO "AuditLog" ("id", "actorType", "actorId", "actorName", "action", "details")
SELECT gen_random_uuid()::text, 'SYSTEM', 'SYSTEM', 'Set names', 'NAME_PRODUCT', 'Set ' || "setNumber" || ' is now called ' || "name" || '.' FROM named;
