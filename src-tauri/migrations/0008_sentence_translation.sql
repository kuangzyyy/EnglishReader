UPDATE translation_batches
SET status='uncertain', error='ai_uncertain', finished_at=unixepoch()
WHERE status='sent';

UPDATE translation_units
SET state=CASE WHEN (SELECT state FROM translation_jobs WHERE id=job_id)='cancelled'
               THEN 'cancelled' ELSE 'pending' END,
    generation=NULL, retry_at=0
WHERE state='sent';

DELETE FROM translation_sources WHERE kind='word';

UPDATE translation_jobs
SET scope=json_remove(scope,'$.words'), prompt_version=2,
    state=CASE WHEN state='running' THEN 'queued' ELSE state END,
    error=CASE WHEN state='running' THEN 'ai_uncertain' ELSE error END
WHERE prompt_version=1;

-- Excluding all legacy word units is safe only when the original sentence
-- inventory and each sentence's nonempty parts are still present.
UPDATE translation_jobs AS j
SET state=CASE WHEN json_array_length(j.scope,'$.scanPages')>0
                    OR json_extract(j.scope,'$.unreadable')>0
               THEN 'partial' ELSE 'complete' END,
    error=NULL, finished_at=coalesce(finished_at,unixepoch())
WHERE json_extract(j.scope,'$.sentences')>0
  AND json_extract(j.scope,'$.sentences')=(
      SELECT count(*) FROM translation_sources s WHERE s.job_id=j.id)
  AND NOT EXISTS(
      SELECT 1 FROM translation_sources s WHERE s.job_id=j.id AND s.parts<>(
         SELECT count(*) FROM translation_units u WHERE u.job_id=j.id AND u.target=s.id
           AND u.state='done' AND length(trim(u.answer))>0));

ALTER TABLE chat_answers ADD COLUMN estimated_input INTEGER;
ALTER TABLE chat_answers ADD COLUMN reserved_output INTEGER;
ALTER TABLE translation_batches ADD COLUMN reasoning INTEGER;
