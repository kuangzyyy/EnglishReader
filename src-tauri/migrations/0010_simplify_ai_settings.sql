UPDATE ai_profiles
SET saved = json_remove(saved, '$.contextTokens', '$.outputTokens', '$.inputPrice', '$.outputPrice',
                       '$.chatInputTokens', '$.chatHistoryTokens', '$.chatSessionTokens', '$.chatSessionCost');

-- Pausing preserves completed units and lets the user explicitly restart paid work.
UPDATE translation_jobs SET state = 'paused', error = NULL, finished_at = NULL
WHERE state = 'budget';

UPDATE translation_jobs SET token_limit = NULL, cost_limit = NULL
WHERE token_limit IS NOT NULL OR cost_limit IS NOT NULL;
