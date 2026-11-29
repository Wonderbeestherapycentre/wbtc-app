-- Reschedule links between sessions.
-- When a session is rescheduled, the original is kept (e.g. absent / UNCOMPLETED) and a new
-- session is created on the new date:
--   original.reschedule_to   -> the new session
--   new.reschedule_from      -> the original session
-- The original is billed; the new (rescheduled) session is not billed.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "reschedule_from" UUID REFERENCES "sessions"("id") ON DELETE SET NULL;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "reschedule_to" UUID REFERENCES "sessions"("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "sessions_reschedule_from_idx" ON "sessions"("reschedule_from");
CREATE INDEX IF NOT EXISTS "sessions_reschedule_to_idx" ON "sessions"("reschedule_to");
