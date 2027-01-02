# View chats

A view has one permanent ID and one `views/<id>` tab from its sketch screen through
its compiled applet. The views API returns a flat union: unfinished views carry a
startup `status`, while compiled views carry `status: "compiled"`. `GET /views` lists
compiled views; unfinished ones come from the workspace state (`GET /state`), and the
client merges the two. Native transcripts remain owned by each harness.

In a remote workspace, unfinished views are the visitor's and compiled ones the owner's; see
[Chat and agent](remote-workspaces.md#chat-and-agent).

Chats belong to a workspace. A chat's `tabId` in the workspace state optionally attributes it to
a view or Scratchpad. Completion changes neither attribution nor selection.
The displayed chat is `pinnedSessionId ?? selectedSessionIdForTab ?? null`.
A null selection means a fresh composer. Its first send creates an attached chat.

## Creation

Manual creation makes a pending view without a chat. First submission creates a
fresh chat, attaches and selects it, and sends the prompt and optional sketch.

`moi views create --requirements "…"` creates a pending view without creating or
attaching a chat. It returns `viewId`, `mode: "in-place"`, and `buildInstructions`
so the caller can continue building in its current turn. No execution session is
assigned. The CLI adds the pending tab in the background. Until the view compiles,
the tab and view show the usual building indicators. Without a session ID, Moi
cannot detect a stalled build.

Agents always use `moi views create --from-session <id> --requirements "…"`.
If the source chat is pinned, Moi records it as the builder and returns
`mode: "in-place"` with build instructions. The chat continues its current turn
and keeps its original tab. A pin on another chat has no effect.

Otherwise, Moi prepares a child chat. Forks snapshot available source history immediately; they do not wait for
the source turn to finish. The child ID is saved before reading its history. When
that read succeeds, Moi saves the last inherited turn as a display cutoff before
creating the view and sending its requirements. Unsupported forking starts a
fresh chat. Other errors stop startup.

The new tab and its child chat appear together in personal state. After send
acceptance, the CLI returns `viewId`, `mode: "handoff"`, and `sessionId`. The source
agent replies with a view link. Creation and completion both leave the active tab alone.

Each new workspace gets `firstRun.welcome` on its local registry entry, including
imports and shared workspaces. The first window to clear it shows a three-second welcome.
Workspaces created from an idea also get `firstRun.build`, which keeps the build
screen on Overview until the user chooses **Go to overview**. Both steps are cleared with
`DELETE /api/workspaces/:id/first-run/:step` on this installation. Its `claimed` result
is true only for the first request, which is how one window wins the welcome.

Overview shows progress while its agent or any view is building. Once work stops,
the workspace is ready if at least one view compiled. Otherwise setup failed.
Individual tabs flag stalled or failed views.

The view build screen is independent. While the view builds, Moi hides
chat if its build session has a fork parent and belongs to the view's tab. A fresh
chat fallback keeps its regular layout. A stalled or failed build offers chat recovery.

Manual submission sends to the pinned chat when present, without changing its
attribution or the new view's empty selection.
Unpinning reveals the view's selected chat or an empty composer.

## Agent context

Build instructions are sent once when a chat starts working on a pending view.
They supply the view ID, source path, and available icons. The workspace skill covers the build steps.
A fresh chat receives the saved requirements and can resume only when the previous
builder is idle. Forked requests include a reminder to treat inherited history as background.

Browser messages include `activeTab` with its ID, title, and URL parameters, plus
`applet: { kind, id }` for applet sends. The server supplies `session: { id, tabId, pinned }`
on every send. Matching applet and active-view details are rendered once. Programmatic
sends omit an unknown `activeTab`. Fork provenance remains internal.

## State and completion

Each workspace's `DATA_DIR/workspaces/<workspace id>/state.json` holds its pending
views. Their startup statuses are `draft`, `starting`, `submitted`, and `failed`.
Building/waiting presentation derives from normal session activity.
`buildSessionId` identifies the builder, including
pinned execution, independently of chat attribution. Ordinary messages update build state
only when the sending chat matches this ID.

`moi views set <id> --title "…" --icon <id>` updates pending metadata only. A successful
bundle reveals the compiled view, whose manifest config supplies its title/icon, and
removes the pending record. There is no completion-time chat or tab reassignment.

The same `state.json` holds chat attribution, fork provenance, per-tab selections and
the workspace pin. Each turn uses the model, effort and speed from your workspace’s
`chatSettings`, even when you switch chats or views. Submitting a view and renaming a chat each
update it in one write. `GET /api/workspaces/:id/state` returns it; every write
(`PUT`/`DELETE /sessions/:id/pin`, `PUT`/`DELETE /sessions/:id/selection`,
`PATCH /state/chat-settings`, `POST /sessions/:id/archive`) answers with the new state,
and every change is published as `personal-state:changed` with the whole state. A `revision`
that goes up with each change lets clients drop an older copy that arrives late.
With Collab enabled, unpinned selections are local to each browser tab. Until a
browser tab chooses a chat, it uses the server selection so CLI view handoffs open
on their child chat. Choosing New chat saves an explicit empty selection locally.
The workspace pin remains shared.
Browser composer drafts use session identity or the fresh view-tab identity.
Native session renames move those session references together.

## Failures and history

`fork.fromSessionId` is saved immediately after child creation. When the initial child
history read finds copied turns, `fork.throughMessageId` identifies the last
one. Inherited turns and notices stay hidden behind a context indicator. When
there is no cutoff, the full transcript remains visible. A failed initial read
does not block the build or later sends, and later reads never move the cutoff.

Startup failures preserve created chats. Errors report the child ID and, if already
created, the view ID. Interrupted startup becomes failed on restart and is never
replayed automatically.

Deleting or discarding a view stops its build, including any other work in the
same chat turn. If the build finishes first, Moi deletes the completed view.
Moi archives only chats attached to the deleted tab, preserving their history
and fork provenance. An archive failure keeps the view available to retry.

`session:archived` notifications clear the chat from every connected browser's cache and local
selections. Local selections become explicitly empty so they do not fall back to
another server-selected chat. Unrelated selections and pins remain unchanged.

## Implementation

[`send-message.ts`](../server/sessions/send-message.ts) prepares workspace messages and sends them to the harness.
[`view-sessions.ts`](../server/sessions/view-sessions.ts) coordinates view creation and build handoffs.
`pending-views.ts` in the same directory owns pending-view persistence;
`store.ts` owns chat entries, `selected.ts` owns selections and pins,
`archive.ts` owns archiving, and `lifecycle.ts` coordinates ID renames.
Compiled view manifests and build completion live in `server/applets/views.ts`.
CLI creation and metadata commands live in `server/cli/commands/views.ts`.
On the client, `client/features/workspace/workspace-state.ts` owns the one state cache,
its writes, and the app-wide `personal-state:changed` listener.
