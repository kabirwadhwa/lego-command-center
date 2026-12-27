-- Delivery cost to us per unit, counted by the Radar when a shop does not state its own.
ALTER TABLE "RadarSettings" ADD COLUMN IF NOT EXISTS "shippingPerUnit" DOUBLE PRECISION NOT NULL DEFAULT 0;
