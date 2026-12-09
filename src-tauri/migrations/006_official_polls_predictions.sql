-- Official Twitch polls and predictions: twitch_id marks a record that lives on Twitch.
-- twitch_votes holds the totals Twitch reports for an official poll option (NULL = counted locally from chat).
ALTER TABLE polls ADD COLUMN twitch_id TEXT;
ALTER TABLE poll_options ADD COLUMN twitch_votes INTEGER;
ALTER TABLE predictions ADD COLUMN twitch_id TEXT;
