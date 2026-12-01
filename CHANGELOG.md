# Release Notes

## 1.6.0 - 2026-12-01

### Extensions you can install, update, and trust

- Extension manifests now declare a version and a compatible app range. An incompatible extension stays installed but does not load, shows why, and recovers on its own once the app version fits.
- Installing from a folder or git source starts with a preview that writes nothing, can be pinned to an expected content digest, and refuses unsafe git refs. Updates are staged and swapped, so a broken, incompatible, or blocked update keeps the working version.
- Extensions can bring MCP servers. They follow the same per-agent scope and approval gates as other MCP servers.
- The Extensions page was rebuilt around preview before install, scan warnings, one switch per agent, and confirmations before the first enable or a global change. WebChat suggests an installed extension only when a request explicitly needs it, and the suggestion can be dismissed.
- A guide to writing an extension ships in `extensions/README.md` and in the in-app docs.

### Control over every turn

- Stop now closes in-flight model requests within a second, and no further model or tool call starts in a stopped turn, in WebChat and in surface assistants.
- Each turn records its model calls, tokens, and cached tokens, with cache usage counted per provider.
- Large tool outputs are stored only in the calling agent's own folder, memory tools never store their output, and stored files cannot be reached through symlinks.
- Shell commands that time out also stop their child processes, and Windows argument quoting is consistent on every path.
- Channel credentials entered in Settings (Telegram, Discord, Slack, BlueBubbles, Microsoft Teams) are saved to the encrypted secret store once the connection works, never copied into the process environment, take precedence over `.env.local`, and are removed on disconnect.

### More grounded, faster answers

- Answers worked out from evidence you supply, such as an incident diagnosis, no longer introduce figures, durations, or times the evidence does not state or directly imply; flagged sentences are rewritten. Diagnoses also skip an unnecessary reasoning pass and answer faster.
- Exact repository lookups and counts are re-checked against the file text that was read, and each answer gets one final rewrite instead of two. Background memory context no longer adds a query-rewrite model call before every turn.
- Plans for other products no longer inspect this repository or open with a forced verdict line or a generic "Answer" heading. Requested sections keep one heading style, and a format repair can no longer shorten a long answer into a summary.
- Research answers keep a single linked source list, link the gathered pages they mention, and stay on official sources when official documentation is requested. Research answers and repository audits that already separate facts, inference, and unknowns no longer get a generic evidence block appended.
- Capability answers keep their summary verdicts consistent with their own status rows and describe local probes precisely.
- Background learning stays on the configured models, and DeepSeek models reached through OpenRouter keep reasoning off in tool loops, with light reasoning only for exact selection and count passes.
- File search walks the whole tree, file tools refuse the database, memory index, and local secrets key, citations of workspace files that do not exist are removed, and credential masking covers more key names and deeply nested data.

### Verification

- Windows-native verification passed TypeScript, lint with no new warnings, the production build, and all 88 release suites.

## 1.5.0 - 2026-09-02

### Contextual discovery and durable teammates

- Added contextual discovery that ranks useful commands, tools, skills, agents, workflows, and setup actions from the current page, configuration, and stated intent. Suggestions remain dismissible, and the optional tip bar is off until the operator enables it.
- Added Bot/teammate mode inside the existing Agents and WebChat surfaces: choose a configured teammate, open its stable conversation, keep agents pinned above recent chats, and track unread replies without introducing another chat engine or primary tab.
- Added durable inter-agent inbox records with canonical agent identities, operator-safe previews, and row-level read markers that remain correct when messages share a timestamp.
- Added registered response cards for selected context and performance receipts, with bounded rows and safe internal actions.

### Reviewable learning and recovery

- Protected startup-profile edits now create content-addressed revisions, and skill changes gain version history, rollback, stale-edit conflict checks, security rescans, and bounded support-file updates.
- Conversation review can propose new skills, patches, or support material, but proposals must pass review before application and cannot silently overwrite changed targets.
- Computer Use sessions can become inactive, review-only workflow drafts. Only successful observed actions are retained; approvals, typed-input placeholders, and secret placeholders remain explicit.
- Tool failures now use one typed failure contract for retry timing, authentication/quota stops, no-progress detection, and strategy-switch guidance instead of repeating the same failed call.

### Runtime and performance

- Long chat histories are cursor-paged, MCP tool discovery is coalesced and cached, extension runtimes expose disposal hooks, and composer context references remain bounded and inspectable.
- Memory recall, repository audits, and final synthesis received stricter evidence and certainty handling without adding prompt-specific shortcuts.
- High-certainty repository, web-research, capability-state, and workflow-inventory tasks skip a redundant planner-model round, while ambiguous design work keeps adaptive planning. Response-only synthesis now streams provider tokens directly.
- In the focused Windows-native DeepSeek V4 Flash recheck, median time to first token improved from 30.9s to 19.0s across three repeated cases; the response-only planning case improved from 14.5s to 0.9s.
- Windows verification passed TypeScript, the production build, 369 repository checks, 57 universal-agentic checks, 23 enhancement checks, and 16 responsive UI checks.

## 1.4.1 - 2026-08-01

### Grounded execution and release hardening

- Kept generic external-project planning on the requested product instead of inspecting the Disp8ch repository unless the operator explicitly asks about this app or its source.
- Added explicit response contracts for requested `Return:` sections, including exact order and section counts, while preserving model-led analysis and evidence.
- Strengthened capability audits with implementation and dependency preflight, callable-versus-registered consistency checks, and evidence-bound reporting instead of configuration-only claims.
- Expanded credential redaction across final answers, logs, workflow traces, persisted execution data, and exports without hiding ordinary provider setup guidance.
- Fixed hierarchy role resolution and root recovery, Council roster stability, transcript citation cleanup, dynamic-run timestamps, Next.js async route parameters, and single-model supervised-run fallback.
- Updated Next.js, Sharp, the MCP SDK, and affected transitive parser/archive packages to patched releases; fresh npm and pnpm audits report zero known vulnerabilities.
- Windows-native verification passed TypeScript, the complete production build, all 71 release suites, 33 security checks, 28 audit-discipline checks, 33 routing checks, 24 synthesis checks, and the 15-step live Build Week flow.

## 1.4.0 - 2026-07-21

### Supervised delivery from meeting to verified result

- Added Supervised Runs with resolved planner, implementer, and reviewer roles; saved delivery policies; single-model fallback; acceptance contracts; bounded repair; evidence, budget, cancellation, and human-review gates; and exportable outcome receipts.
- Connected role selection to Hierarchy and model intent to Settings while keeping Workflows responsible for execution. Exact role, agent, and model assignments are frozen into each run and preserved in its Work Trail.
- Added consent-gated Live Sessions with persistent chunked transcripts, editable speakers, timestamp-cited questions, structured findings, Delivery Briefs, and confirmed handoffs into existing Boards, Council, Goals, Workflows, Memory, and supervised delivery paths.
- Added Files Projects for allowlisted repository roots, bounded secret- and ignore-aware scanning, TypeScript structure and import relationships, working-tree impact analysis, cited repository questions, exact source ranges, local previews, and cross-tab handoffs.
- Unified Design and Project publishing behind a provider-neutral service with validation gates, explicit operator confirmation, deployment lifecycle records, revocation, and idempotent feedback-to-revision proposals.
- Reworked Activity Work Trails around the achieved outcome first, with the original decision, ownership, proof, source, public result, cost, and next action connected to the complete technical event history.
- Design Studio now persists a structured UI/UX plan covering users, flows, screens, states, visual direction, responsive behavior, and accessibility alongside preview, editing, validation, versions, and publishing.
- Removed the vulnerable local-transformer and expression-evaluator chains, migrated WhatsApp to the maintained Baileys package, and upgraded Next.js, Drizzle, Nodemailer, Electron, MCP, WebSocket, and release tooling to patched lines. Both npm and pnpm audits now report zero known vulnerabilities.
- Windows-native release verification passed lint with tracked warnings only, TypeScript, the complete production build, and all 71 release suites.

## 1.3.2 - 2026-07-12

### Cyberdeck interface and cross-surface reliability

- Replaced the previous terminal styling with a responsive Cyberdeck HUD system using locally bundled IBM Plex Sans, IBM Plex Mono, and Chakra Petch fonts, adaptive warm ink/paper themes, accessible signal-red tokens, and reduced-motion-safe court animations.
- Rebuilt the Dashboard information hierarchy, refreshed the README screenshots, and aligned Hierarchy topology, Council court, Workflows, Boards, WebChat, Settings, and shared navigation with the new visual system.
- Council now handles long participant names, concise option labels, newline-delimited choices containing commas, provider deadlines, compact mobile layouts, and reduced-motion court states without phantom options or votes.
- Cross-tab WebChat routing now keeps read-only research out of mutation plans, preserves rich responses when requested artifacts are concise, streams real model tokens, and bounds evidence, repository, learning, and design work.
- Workflow design guidance now uses the executable node catalog, exact fields and enums, durable deduplication, loop item paths, retry placement, and explicit delivery gates instead of plausible but invalid graph shapes.
- Workflow execution now activates only the selected conditional branch inside each loop iteration and retries configured read-only error results without retrying external sends. WebChat, split-text, and channel-status nodes also return the exact output aliases advertised by their catalog contracts.
- Windows-native verification covered lint, typecheck, production build, the full release aggregate, focused routing and workflow regressions, live Council states, cross-tab WebChat flows, and responsive UI screenshots.

## 1.3.1 - 2026-07-06

### Refactor and performance pass

- Agent and role reads now use short-lived caches with explicit invalidation, reducing repeated database work during API calls and agentic turns.
- Workflow list, agent list, role list, and document list payloads are pruned for summary views while preserving full detail fetches where needed.
- Workflow templates, engine tool catalogs, and channel router built-ins were split into smaller modules without changing their public behavior.
- Broad composition follow-ups now keep exact formatting while avoiding shallow rewrites for technical transformation requests.
- Website assets now use the Astro image pipeline, optimized social images, font preloads, and a single scroll handler for better page performance.
- Release verification covered lint, typecheck, build, release regression, live DeepSeek scripts, API micro-benchmarks, website checks, and paired comparison runs.

## 1.3.0 - 2026-07-03

### Tab audit performance and UX

- Workflow editor undo/redo now survives repeated add -> undo -> redo sequences, avoids duplicate hotkey handling, and ignores no-op React Flow layout changes when preserving redo history.
- Workflow editor rendering now uses narrow Zustand selectors, memoized React Flow node styling, and memoized custom node components so config edits do not force unrelated store subscribers and canvas nodes to re-render.
- Council failed model calls and unparseable responses no longer add phantom votes to the first option; errored participants are excluded from tallies while degraded-result warnings still report failed calls.
- Council templates now restore selected participants through state instead of DOM checkbox clicks, save through an app dialog, align option guidance with the 8-option service cap, and show live round/vote progress during runs.
- The shared client data cache now dedupes concurrent first fetches, and DeepSeek V4 Flash model IDs now resolve to non-zero cost estimates, including provider-prefixed IDs.
- Workflows list cards now load from server-side summary rows by default, with full graphs requested explicitly by the editor and duplicate flow. Card health checks are batched into one debugger request.
- Chat markdown parsing and message rows are memoized so streaming a long session no longer reparses every historical assistant message on each frame.
- Design Studio code preview updates are debounced, assistant completion refreshes only the active project/artifact path when possible, and project/artifact creation plus errors use in-app UI instead of browser prompt/alert calls.
- Hierarchy heavy extracted panels are memoized, empty organizations now explain when registered agents are not members, and the global websocket badge debounces transient down-state flashes.
- Sidebar version text now comes from package metadata.

## 1.2.0 - 2026-06-30

### Richer computer control

- Added bounded `som`, `vision`, and `ax` capture modes, exact app/window targeting, structured element tokens, local screenshot retention, native zoom, application inventory/launch/focus, direct accessibility value setting, double/right click support, background/foreground dispatch, optional post-action verification, and Cua session cursor lifecycle.
- App launch and focus remain approval-gated. Credential/payment values use the same gate as typing, and catastrophic typed commands or system key combinations are denied even when an approval bypass is requested.
- Windows-native acceptance now covers real app/window inventory, AX and screenshot capture, zoom, and a disposable local form driven through launch, value setting, element click, and observed post-action state.
- WebChat now resolves natural native-window prompts such as "the window titled X" through a bounded computer-observation fast path, avoiding full repo-style synthesis for simple read-only UI inspection. In the Windows DeepSeek comparison, the final natural title prompt completed correctly in 15.9s, and a 3-run stability loop completed correctly in 13.1s, 11.4s, and 11.0s.
- Risky computer-use actions now create inline WebChat approvals tied to the originating session and exact stored action. Credential entry and submit flows stop before mutation until the user chooses Approve once, while the queued action can be denied without rerunning the request.
- Computer-use mode exposes browser DOM tools for ordinary web-page content and keeps Cua for native apps, browser chrome, and operating-system UI. Unsupported "I clicked/navigated/captured" claims are stripped unless the turn has matching browser or computer-use tool evidence.
- Install docs now state that Computer Use is not installed by default. The Cua driver is only added with the explicit first-install opt-in or later from Settings -> Computer Use.

### Element-level Design Studio editing

- Design Studio now includes an in-place assistant backed by the canonical WebChat session and turn APIs. New designs and revisions stay in the visual workspace while the same clean conversation remains available in full WebChat.
- Design requests automatically include the active project, exact artifact and version, selected recipe/system, and optionally the selected element. The write contract updates the same artifact, creates one immutable version, and refreshes the canvas after completion.
- Surface routing now separates visible user text from trusted artifact context, prevents design edits from being swallowed by the fast-memory lane, and normalizes provider-scoped model IDs before direct OpenAI-compatible requests.
- The existing Edit inspector now exposes position, dimensions, spacing, typography, text/fill colors, borders, effects, opacity, flex, and grid controls for each marked element. Preview metadata includes computed styles, geometry, and parent hierarchy, while edit-mode clicks cannot accidentally navigate artifact links.
- Style edits are applied as one structured patch and one immutable version. Attribute patches now operate on opening tags, fixing nested-container corruption and making void image elements editable.
- Fixed Tweaks/Comment mode navigation and a project-switch race that could apply a fast edit to the previously loaded artifact.

### Notebook source work

- Data Sources now separates the source library, curated notebooks, and global WebChat actions more clearly in the UI.
- Notebooks now include an in-place assistant for source-specific follow-ups, with full WebChat available through a return link to the exact notebook.
- Notebook deep links now open the Notebooks view directly instead of landing in the source library.

## 1.1.2 - 2026-06-28

### Computer use, Kanban blocks, and Design Studio intake
- **Computer use (beta, optional, off by default).** A provider-neutral desktop
  control capability with a Cua adapter. Every action is policy-classified —
  observe is read-only but sensitive; payments, deletions, credential entry,
  sends, settings changes, and code execution require approval — and every
  session/action is audited with a visible timeline and Stop control in
  **Settings → Computer Use**. Status/doctor reports are truthful; a missing
  driver reports `missing`, never a faked pass. Stays disabled until installed
  and explicitly enabled.
- **Kanban typed blocks and escalation.** Board tasks gain typed block reasons
  (dependency, needs input, capability, transient, approval, external, unknown)
  with human-readable reasons. Same-cause repeats are fingerprinted and counted;
  repeated transient blocks and any repeated capability block escalate to human
  triage in the Attention Center. Dependency blocks keep auto-resuming when their
  blockers complete. Blocked cards show the reason kind, recurrence, age, and
  recovery actions (Resolve, Ask human, Convert to approval, Create unblock task,
  Retry once), plus a board-level "Needs human" filter.
- **Honest tool-evidence claims.** A chat answer can no longer say it navigated
  the browser, took a screenshot, or controlled the desktop unless a matching
  browser/computer-use tool actually ran that turn; unbacked claims are removed
  and replaced with an honest "could not verify" note. Neutral descriptions of
  what a capability can do are unaffected.
- **Cua doctor accuracy.** Computer-use Doctor prefers the driver's in-session
  health report, so it no longer shows a false "degraded" just because the app
  process cannot open the interactive window station (e.g. when launched from
  WSL). Settings → Computer Use now gives concrete install commands, the Windows
  driver-path fallback, a WSL/SSH caveat, and a telemetry opt-in note.
- **First-install Computer Use option.** The one-line installers and cloned
  checkout installer now support `--with-computer-use` / `-WithComputerUse` or
  `DISP8CH_WITH_COMPUTER_USE=1`. This installs the optional Cua driver, writes
  only non-secret local flags (`DISP8CH_ENABLE_COMPUTER_USE`,
  `DISP8CH_CUA_DRIVER_CMD`, telemetry off by default), and still requires
  **Settings → Computer Use → Run doctor** before the capability is ready.
  Observe-only calls also fall back to a read-only active-window title when Cua
  returns no visible OCR text.
- **Model routing and workflow smoke hardening.** Smart routing now respects the
  same priority convention as the rest of the app, preserves local model IDs
  with tag separators, and resolves the selected route's own API key/base URL
  instead of borrowing the current provider's credentials. Background learning
  also respects model priority before cost so a lower-priority local server does
  not get selected just because it is free. The live template smoke now cleans
  up generated workflows, and support-triage testing stops at the review draft
  while verifying the user-visible send remains a separate approval boundary.
- **Design Studio intake and template contract.** A four-card start area
  (Generate from brief, Import screenshot/mockup, Import HTML/source, Start from
  template), a template gallery backed by recipe packs (required sections,
  quality checklist, output contract), and a curated design-system picker with
  tokens and progressive disclosure. Imported images and framework/source code
  are references by default and convert to editable standalone HTML on request;
  standalone HTML opens directly as an artifact.

### Cross-surface memory candidates

- Context can move into durable memory from chat, a workflow result, a Board
  task, a Council verdict, or a notebook finding through one evidence-linked,
  reviewable path. Candidates are not memory: nothing is retrievable until a
  candidate is explicitly applied.
- Promotion reuses the exact `applyMemoryOperations` + visibility code that
  direct workflow memory uses, so workflow-private scope stays private (enforced
  before ranking) and broader agent sharing remains explicit. Scope, workflow
  id, execution id, and node id come from runtime context, never from model
  arguments.
- The Memory Store node gains a "Review before saving" option that proposes a
  candidate instead of writing; the default stays direct-save so deliberate
  user-authored nodes are unchanged. WebChat self-learning memory proposals now
  become candidates (skill/test proposals keep their existing queue). Boards,
  Council, and notebooks expose a compact "Propose memory" action.
- Deterministic conflict and freshness checks classify and flag only — never
  auto-resolve: exact duplicates offer "Reinforce existing"; a semantically
  similar candidate that contradicts an existing preference/fact is flagged as a
  possible conflict and requires the operator to choose Keep both, Replace,
  Mark superseded, or Reject. Fact-like candidates get a review window;
  preferences and identity facts never auto-expire.
- Review lives in the existing Memory Explorer ("Review candidates" section,
  not a new tab) with source/scope badges, evidence, conflict state, an exact
  write preview, and a direct link back to the originating surface. Candidate
  state transitions are audited through `memory_promotion_events`.

## 1.1.1 - 2026-06-24

### Workflow approval and memory scope

- Every material workflow side effect is classified by a single canonical effect
  model and checked immediately before its handler runs — normal nodes, loop
  bodies, retries, partial runs, sub-workflows, and dynamic runs all pass through
  one executor guard. No side-effect-capable path bypasses it.
- Configuration-sensitive nodes are classified by their actual settings: an HTTP
  GET is a read while a POST is an external write and a DELETE is destructive;
  SQL is classified by verb with unbounded UPDATE/DELETE and schema changes
  treated as destructive; git, system command, clipboard, document, scheduler,
  and board actions are classified per action.
- Approval modes: `balanced` (reads run automatically, low-risk reversible local
  writes run automatically, external writes/sends need approval, destructive/
  credential/financial need just-in-time human approval, unknown is denied),
  `strict` (every write/send needs human approval), and `custom` (per-node
  auto/human/deny). Existing workflows without a policy keep working but surface
  audit warnings.
- Approvals are durable, hash-bound, and one-time: a grant authorizes the exact
  workflow version, node, target, and payload, so a changed action cannot reuse
  an old approval and a completed side effect cannot be repeated. They appear on
  the existing Approvals surface and Attention Center beside tool/MCP/task
  approvals.
- Tools called inside an AI Agent inherit the workflow's effect policy, so an
  HTTP write, browser mutation, message send, or destructive tool cannot bypass
  the boundary by being nested inside an agent node. The approval UI names the
  workflow and step, shows a redacted exact-action preview, and offers only
  Deny or Allow Once.
- A small hardline floor blocks catastrophic host operations (raw-disk writes,
  filesystem-root deletion, host shutdown, fork bombs) that no approval — human,
  model, saved grant, cron, or retry — can authorize.
- Unattended cron/webhook/background runs fail closed for high-risk and
  irreversible effects unless a bound pre-authorization matches.
- Workflow memory is now scoped: a workflow's saved memory is private to that
  workflow by default for new nodes, and is shared with an agent only when
  "This agent" is selected. Scope is enforced before ranking and derived from
  runtime context, never from model arguments. The AI Agent node can run with no
  durable memory, this-workflow memory, or full agent memory; "this workflow" and
  "no durable memory" exclude the agent-wide MEMORY.md. Existing nodes normalize
  to agent scope for compatibility.
- The Security audit reports unknown-effect nodes, legacy agent-wide workflow
  memory, and external sends that can run unattended without an approval policy.
  The pre-run dry-run now summarizes automatic, approval, and blocked steps plus
  each node's effect badge and memory scope.

### Model setup documentation

- README and Help & Docs now explain all supported first-model setup paths:
  online API keys, fully local models, Claude account OAuth for Anthropic model
  access, and Codex account sign-in for optional coding-agent delegation.
- OAuth guidance now emphasizes local auth state, secret references, validation,
  and the distinction between primary chat providers and optional coding-agent
  backends.
- Public-release validation allows intentional Codex OAuth documentation while
  still blocking private backend markers, credential-shaped values, local auth
  files, databases, and private workspace state.

## 1.1.0 - 2026-06-23

Hardware-aware local model setup, governed MCP execution, stronger browser navigation, and professional public-release automation.

### Local model setup

- Hardware-aware quality, balanced, and speed recommendations from installed GGUF files, exact Ollama tags, detected runtimes, and current RAM/VRAM evidence.
- MoE-aware GGUF metadata, native llama.cpp fit evidence, honest hybrid and memory-risk classifications, and already-loaded model detection.
- Already-running llama-server recommendations now show one concise readiness message instead of repeating status text and launch commands on every card.
- Confirmation-gated local calibration and non-blocking post-connection advice without automatic downloads or model replacement.

### MCP governance

- Agent and organization scope applied consistently to MCP discovery and execution.
- Open, guarded, and strict approval postures with a human floor for write and unknown tools.
- Redacted, one-time approval records with scope rechecks, originating-session delivery, audit history, and Attention Center visibility.

### Design, WebChat, and release quality

- Design briefs containing feature cards or follow-up wording no longer misroute as board mutations.
- Natural requests for browser navigation or other tool families now reach the agent tool loop instead of being mistaken for workflow names or app-action plans.
- Browser navigation now puts compact semantic headings, articles, and list items before page chrome while preserving visible page order, improving local-model accuracy on dynamic pages.
- XML-style direct tool-call elements are blocked from user-visible answers.
- Help & Docs includes a permanent, collapsible release history.
- The README now gives non-technical users a guided Speed, Balanced, or Quality local-model setup path.
- Public exports include this changelog and the associated release regressions.

## 1.0.0 - 2026-06-23

Initial public release of the local-first disp8ch AI workspace.

### Highlights

- Agentic WebChat, background agents, Activity, Work Monitor, and attention notifications.
- Hosted and local providers with hardware-aware quality, balanced, and speed recommendations.
- Visual workflows, schedules, signed webhooks, approvals, queues, replay, versions, and run history.
- Boards, Hierarchy, Council, Dynamic Runs, and reusable research departments.
- Data Sources, notebooks, local memory, reviewable learning, skills, extensions, and MCP servers.
- Persistent Design Studio artifacts with uploads, preview, source editing, versions, validation, and export.
- Hardened desktop shell with shortcuts, native notifications, deep links, update verification, and database import.
- Secret references, redaction, operator-gated APIs, approval boundaries, and clean public-release export checks.

The in-app version is available under **Help & Docs -> Release Notes**.
