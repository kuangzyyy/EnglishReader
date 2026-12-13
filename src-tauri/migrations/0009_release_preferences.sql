ALTER TABLE chat_turns ADD COLUMN reference_mode TEXT NOT NULL DEFAULT 'selected'
  CHECK (reference_mode IN ('none','selected','full'));
