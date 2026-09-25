-- Floor gate: an RSO who is on the floor but not given walk-ins.
--
-- Two kinds, both skipped by the walking rotation only. A customer who asks
-- for that RSO by name is still handed to them (a personal visit), and the
-- RSO's walking count is never changed.
--
-- crm.floor_roster.no_walking
--     Today only. The gate marks an RSO "In · no walking". It lives on that
--     day's roster row, so the next day starts without it. Only a present
--     row can carry it.
--
-- crm.floor_rotation.walking_band
--     Until removed. A manager marks "Walking band" for an RSO at one
--     showroom. floor_rotation is already the one row per showroom that
--     every walking is decided under (SELECT ... FOR UPDATE), so a band
--     change and a Give cannot interleave, and it survives midnight like
--     the pointer does. No new table.
--     One JSON object per change, never deleted:
--       { "employee_id": 12, "set_by": 8, "set_by_name": "Mina",
--         "set_at": "...", "removed_by": null, "removed_by_name": null,
--         "removed_at": null }
--     The band is active while removed_at is null. Removing it fills the
--     removed_* fields, so who set it, who removed it and when stay on
--     record, the same way floor_roster keeps marked_by and marked_at.
--
-- Apply BEFORE deploying the floor code that reads these columns. Without
-- them the floor answers 503 "The floor database update has not been
-- applied." Idempotent: safe to re-run.

ALTER TABLE crm.floor_roster
    ADD COLUMN IF NOT EXISTS no_walking BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE crm.floor_roster DROP CONSTRAINT IF EXISTS floor_roster_no_walking_present;
ALTER TABLE crm.floor_roster
    ADD CONSTRAINT floor_roster_no_walking_present CHECK (NOT no_walking OR present);

COMMENT ON COLUMN crm.floor_roster.no_walking IS
    'Present today but skipped by the walking rotation (today only). A customer '
    'who asks for this RSO by name is still handed to them.';

ALTER TABLE crm.floor_rotation
    ADD COLUMN IF NOT EXISTS walking_band JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE crm.floor_rotation DROP CONSTRAINT IF EXISTS floor_rotation_walking_band_array;
ALTER TABLE crm.floor_rotation
    ADD CONSTRAINT floor_rotation_walking_band_array CHECK (jsonb_typeof(walking_band) = 'array');

COMMENT ON COLUMN crm.floor_rotation.walking_band IS
    'Walking band history for this showroom: one object per change '
    '{employee_id, set_by, set_by_name, set_at, removed_by, removed_by_name, removed_at}. '
    'Active while removed_at is null. The RSO is skipped by the walking rotation '
    'until a manager removes it; personal (asked-for) customers still reach them.';
