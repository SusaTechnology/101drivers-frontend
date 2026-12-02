-- Customer.pickupNotes — the optional unit / suite / pickup-access notes
-- the business signup form collects for the selected directory business
-- (e.g. "Unit 150-170, gate code, dock B"). Additive only: nullable
-- ADD COLUMN, no table rewrite, existing rows untouched.
ALTER TABLE "Customer" ADD COLUMN "pickupNotes" TEXT;
