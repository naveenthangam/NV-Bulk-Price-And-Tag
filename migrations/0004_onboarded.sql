-- Forced plan-selection onboarding gate.
-- Until the merchant explicitly chooses a plan (even Free) on the Plans screen,
-- the embedded app redirects every screen there. New installs default to 0 and
-- must pick a plan before using the app. (The app is not yet published, so the
-- only existing install is the dev store, which will simply confirm a plan once.)
ALTER TABLE shops ADD COLUMN onboarded INTEGER NOT NULL DEFAULT 0;
