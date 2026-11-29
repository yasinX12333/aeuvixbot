-- Phase 10E: move the Deployd runway to Asia/Kolkata (IST).
UPDATE Workspace
SET target_publish_tz = 'Asia/Kolkata'
WHERE id = 'deployd';
