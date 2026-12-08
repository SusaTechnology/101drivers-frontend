-- Metrics retention rollup + driver payout-preference minimums (AB5)

-- Preserve the NUMBERS when old page-view / sign-up / sign-in rows are
-- purged: one row per (UTC day, event type). DELIVERY_* rows are never
-- purged and never need a rollup.
CREATE TABLE "AnalyticsEventRollup" (
    "id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "type" TEXT NOT NULL,
    "events" INTEGER NOT NULL DEFAULT 0,
    "visits" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsEventRollup_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AnalyticsEventRollup_day_type_key" ON "AnalyticsEventRollup"("day", "type");
CREATE INDEX "AnalyticsEventRollup_type_day_idx" ON "AnalyticsEventRollup"("type", "day");

-- Driver-set pay minimums (all optional — null = see everything; only
-- set when the driver explicitly applies them in Preferences).
ALTER TABLE "DriverPreference" ADD COLUMN "minPayoutPerJob" DOUBLE PRECISION;
ALTER TABLE "DriverPreference" ADD COLUMN "minPayoutPerMile" DOUBLE PRECISION;
ALTER TABLE "DriverPreference" ADD COLUMN "maxTripDistanceMiles" DOUBLE PRECISION;

-- Change history: one row per applied change (date + values) — the
-- compliance record showing drivers set their own terms.
CREATE TABLE "DriverPayoutPreferenceHistory" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "minPayoutPerJob" DOUBLE PRECISION,
    "minPayoutPerMile" DOUBLE PRECISION,
    "maxTripDistanceMiles" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DriverPayoutPreferenceHistory_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DriverPayoutPreferenceHistory_driverId_createdAt_idx" ON "DriverPayoutPreferenceHistory"("driverId", "createdAt");
