-- Legacy giveaways keep manual entry closing and have no historical response window.
ALTER TABLE giveaways ADD COLUMN entry_closes_at_ms INTEGER;
ALTER TABLE giveaways ADD COLUMN subscribers_only INTEGER NOT NULL DEFAULT 0 CHECK (subscribers_only IN (0, 1));
ALTER TABLE giveaways ADD COLUMN response_window_minutes INTEGER CHECK (response_window_minutes > 0);
ALTER TABLE giveaways ADD COLUMN response_deadline_at_ms INTEGER;
ALTER TABLE giveaways ADD COLUMN winner_responded_at_ms INTEGER;

-- NULL means evidence is still open. Both 0 and 1 are saved outcomes.
ALTER TABLE giveaways ADD COLUMN prize_received INTEGER CHECK (prize_received IN (0, 1));
ALTER TABLE giveaways ADD COLUMN evidence_reason TEXT;
ALTER TABLE giveaways ADD COLUMN evidence_moderator_note TEXT;
ALTER TABLE giveaways ADD COLUMN evidence_saved_at_ms INTEGER;

CREATE INDEX idx_giveaways_awaiting_response ON giveaways (winner_id, response_deadline_at_ms)
    WHERE status = 'ended' AND winner_responded_at_ms IS NULL AND response_deadline_at_ms IS NOT NULL;
