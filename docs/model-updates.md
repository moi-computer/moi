# Model update checklist

When OpenAI or Anthropic releases a model, check which Moi features should use it.
Chat reads the provider’s model list. Background actions and chat titles pick their
models separately.

## Check availability

- Check the model ID and supported effort levels in [Codex `model/list`](../server/harness/codex/NOTES.md#models-effort-and-speed-modes) or [Claude `supportedModels()`](../server/harness/claude-code/models.ts).
- Check the CLI versions and accounts used locally and in Moi Cloud. A new model can appear in the desktop app before the CLI lists it.

## Review the defaults

- **Actions.** Review `actionModels` in [Codex](../server/harness/codex/run-action.ts) and [Claude](../server/harness/claude-code/run-action.ts). Codex pins exact IDs. Claude uses aliases such as `haiku` and `sonnet`, so check what they resolve to before changing them. Check effort for each preset. [Idea discovery](../server/onboarding/jobs.ts) uses `fast`. Omitting the preset selects `normal`.
- **Chat titles.** Check the separate [Codex](../server/harness/codex/session-title.ts) and [Claude](../server/harness/claude-code/session-title.ts) choices if the release changes which model is best for short, low-cost tasks.
- **Chat and workspace builds.** The first workspace brief uses the CLI defaults. Regular chat and forked views use [the workspace chat settings](../lib/chat-settings.ts). Check the picker, saved selections and effort options.
- **Moi Cloud.** In Oblako, `apps/batiok/scripts/build-image.ts` resolves both CLIs from npm at build time. Check the stable and dev image versions before relying on a new CLI feature. A new CLI release needs a new image.
- **Cloud demo.** Check the guest model and effort in `apps/batiok/sandbox/setup.sh` in Oblako. Verify that the demo’s AI Gateway offers the model.

## Verify the change

Update the matching `run-action.test.ts` or `session-title.test.ts` expectations.
Keep historical examples and unrelated test fixtures intact.

```sh
bun test server/harness/run-action.test.ts server/harness/{codex,claude-code}/{run-action,session-title}.test.ts server/onboarding/jobs.test.ts
```

These tests check the requested model and effort. To verify provider access, run a
small action with each changed preset on a test account and check the result.
