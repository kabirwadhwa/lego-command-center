-- The Mastersheet versions of 17 Sep, 30 Nov and 27 Dec 2026 show no lot lowered for a Shopify
-- sale, and its SALES tab has no Shopify orders. The first read after this release takes the
-- Shopify sales the tool knows from before 30 Nov 04:07:10 off our stock, once. Later ones were
-- already taken off by the previous release.
INSERT INTO "IntegrationSync" ("id", "lastSyncAt", "lastOrderSyncAt", "updatedAt")
SELECT 'shopify-catch-up', '2026-10-01 00:00:00', '2026-11-30 04:07:10', NOW()
WHERE EXISTS (SELECT 1 FROM "IntegrationSync" WHERE "id" = 'shopify')
ON CONFLICT ("id") DO NOTHING;
