# Lot Map development

Use `codex-port` for the desktop port. Start with [the development record](docs/codex/progress.md). Keep Claude Code registration and its rendering behavior compatible with upstream. Reuse the shared map drawing before introducing a new representation.

The collector owns event normalization and session isolation. The panel owns presentation. The integration lead owns the transport between them, packaging and host acceptance. Assign disjoint files when developing these pieces in parallel. A separate reviewer should exercise isolation, data minimization and failure paths before release.

Only accept a conversation identity from the host or an explicitly scoped local launch. Never choose a chat by its working directory, activity time or visible title. Use generated fixtures for tests, screenshots and bug reports. Keep prompts, command lines, paths, tool arguments, responses, identifiers from real sessions and local configuration out of public artifacts.

Review the staged diff before each checkpoint. Test the changed component and its consumer. Record the installed host version and distinguish an in-app observation from a simulated protocol test. Verify remote branch heads after pushing. Publishing a release or proposing an upstream merge is an owner decision.
