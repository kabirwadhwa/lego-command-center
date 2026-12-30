-- The client counts the house and wants every stock change by hand until the count is done.
-- Deleting this row switches automatic changes on again; prepare that first, because the next
-- Google Sheet sync then puts the sheet's numbers over the ones set by hand.
INSERT INTO "IntegrationSync" ("id", "lastSyncAt", "updatedAt")
VALUES ('stock-pause', NOW() AT TIME ZONE 'UTC', NOW() AT TIME ZONE 'UTC')
ON CONFLICT ("id") DO NOTHING;
