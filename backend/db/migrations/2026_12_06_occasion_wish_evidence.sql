-- Private call/wish evidence belongs to the existing customer/day record.
-- The separate celebration photo continues to drive "celebrated" scoring.
ALTER TABLE crm.celebrations
    ADD COLUMN IF NOT EXISTS wish_evidence_employee_id INTEGER REFERENCES hr.employees(id),
    ADD COLUMN IF NOT EXISTS wish_private_link TEXT,
    ADD COLUMN IF NOT EXISTS wish_file_name TEXT,
    ADD COLUMN IF NOT EXISTS wish_file_type TEXT,
    ADD COLUMN IF NOT EXISTS wish_file_data BYTEA;
