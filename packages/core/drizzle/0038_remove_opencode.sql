-- OpenCode is no longer a supported agent CLI. Repos and tasks on it move to
-- Claude Code (tasks follow their repo's default), per-CLI OpenCode settings are
-- dropped, past OpenCode steps and messages lose their CLI and session (so a
-- resume starts afresh), and chat proposals to change OpenCode env vars go.
UPDATE `repos` SET `default_cli` = 'claude' WHERE `default_cli` = 'opencode';--> statement-breakpoint
UPDATE `repos` SET `cli_env` = json_remove(`cli_env`, '$.opencode');--> statement-breakpoint
UPDATE `agents` SET
  `models` = json_remove(`models`, '$.opencode'),
  `efforts` = json_remove(`efforts`, '$.opencode'),
  `permission_overrides` = json_remove(`permission_overrides`, '$.opencode');--> statement-breakpoint
UPDATE `tasks` SET `cli` = COALESCE(
  (SELECT `default_cli` FROM `repos` WHERE `repos`.`id` = `tasks`.`repo_id`),
  'claude'
) WHERE `cli` = 'opencode';--> statement-breakpoint
UPDATE `tasks` SET `agent_clis` = COALESCE((
  SELECT json_group_object(`key`, `value`) FROM json_each(`tasks`.`agent_clis`) WHERE `value` <> 'opencode'
), '{}')
WHERE EXISTS (SELECT 1 FROM json_each(`tasks`.`agent_clis`) WHERE `value` = 'opencode');--> statement-breakpoint
UPDATE `backlog_items` SET `agent_clis` = COALESCE((
  SELECT json_group_object(`key`, `value`) FROM json_each(`backlog_items`.`agent_clis`) WHERE `value` <> 'opencode'
), '{}')
WHERE EXISTS (SELECT 1 FROM json_each(`backlog_items`.`agent_clis`) WHERE `value` = 'opencode');--> statement-breakpoint
UPDATE `steps` SET `cli` = NULL, `session_id` = NULL WHERE `cli` = 'opencode';--> statement-breakpoint
UPDATE `chat_messages` SET `cli` = NULL, `session_id` = NULL WHERE `cli` = 'opencode';--> statement-breakpoint
UPDATE `exploration_messages` SET `cli` = NULL, `session_id` = NULL WHERE `cli` = 'opencode';--> statement-breakpoint
UPDATE `chat_messages` SET `actions` = (
  SELECT json_group_array(json(`v`)) FROM (
    SELECT `value` AS `v` FROM json_each(`chat_messages`.`actions`)
    WHERE NOT (json_extract(`value`, '$.kind') = 'update-repo-env' AND json_extract(`value`, '$.cli') = 'opencode')
    ORDER BY `key`
  )
)
WHERE EXISTS (
  SELECT 1 FROM json_each(`chat_messages`.`actions`)
  WHERE json_extract(`value`, '$.kind') = 'update-repo-env' AND json_extract(`value`, '$.cli') = 'opencode'
);--> statement-breakpoint
UPDATE `exploration_messages` SET `actions` = (
  SELECT json_group_array(json(`v`)) FROM (
    SELECT `value` AS `v` FROM json_each(`exploration_messages`.`actions`)
    WHERE NOT (json_extract(`value`, '$.kind') = 'update-repo-env' AND json_extract(`value`, '$.cli') = 'opencode')
    ORDER BY `key`
  )
)
WHERE EXISTS (
  SELECT 1 FROM json_each(`exploration_messages`.`actions`)
  WHERE json_extract(`value`, '$.kind') = 'update-repo-env' AND json_extract(`value`, '$.cli') = 'opencode'
);--> statement-breakpoint
UPDATE `settings` SET `value` = json_remove(`value`, '$.opencode') WHERE `key` = 'quota' AND json_valid(`value`);
