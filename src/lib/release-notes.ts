export type ReleaseNoteSection = {
  title: string;
  items: string[];
};

export type ReleaseNote = {
  version: string;
  date: string;
  title: string;
  summary: string;
  sections: ReleaseNoteSection[];
};

export const releaseNotes: ReleaseNote[] = [
  {
    version: "1.6.0",
    date: "2026-12-01",
    title: "Trusted extensions and more grounded answers",
    summary:
      "Extensions gain versioned manifests, safe install and update, and MCP servers; Stop and per-turn usage give real control over each turn; and answers stay closer to their evidence while getting faster.",
    sections: [
      {
        title: "Extensions you can install, update, and trust",
        items: [
          "Manifests declare a version and compatible app range; incompatible extensions stay installed but do not load, show why, and recover once compatible.",
          "Installs start with a preview that writes nothing, can be pinned to a content digest, and refuse unsafe git refs; updates are staged so a failed update keeps the working version.",
          "Extensions can bring MCP servers under the same per-agent scope and approval gates, the Extensions page was rebuilt around preview and confirmations, and WebChat suggests an installed extension only when a request needs it.",
        ],
      },
      {
        title: "Control over every turn",
        items: [
          "Stop closes in-flight model requests within a second and no further model or tool call starts in a stopped turn.",
          "Each turn records model calls, tokens, and cached tokens; large tool outputs stay in the calling agent's own folder.",
          "Channel credentials entered in Settings are saved to the encrypted secret store, never to the process environment, and are removed on disconnect.",
        ],
      },
      {
        title: "More grounded, faster answers",
        items: [
          "Evidence-based answers no longer introduce figures or times the evidence does not support, and diagnoses answer faster.",
          "Exact repository lookups are re-checked against the file that was read, with one final rewrite instead of two and no extra memory query-rewrite call before each turn.",
          "Plans for other products stay generic, requested sections keep one heading style, research answers keep one linked source list, and official-docs requests stay on official sources.",
          "Windows verification passed TypeScript, lint with no new warnings, the production build, and all 88 release suites.",
        ],
      },
    ],
  },
  {
    version: "1.5.0",
    date: "2026-09-02",
    title: "Contextual discovery and durable teammates",
    summary:
      "The workspace now surfaces relevant capabilities in context, gives each configured agent a durable teammate conversation, and strengthens reviewable learning, recovery, and first-token performance.",
    sections: [
      {
        title: "Discover and work with teammates",
        items: [
          "Discover ranks relevant commands, tools, skills, agents, workflows, and setup actions from the current page, configuration, and stated intent; optional tips remain opt-in and dismissible.",
          "Bot/teammate mode reuses Agents for configuration and WebChat for stable per-agent conversations, pinned teammate access, unread replies, and safe inter-agent inbox delivery instead of adding a duplicate tab or chat engine.",
          "Registered message presenters add bounded context and performance receipts without allowing unsafe external actions through response metadata.",
        ],
      },
      {
        title: "Reviewable learning and recovery",
        items: [
          "Protected profile edits and skill updates gain content-addressed revisions, rollback, stale-edit conflict checks, security rescans, and review-gated skill patches or support files.",
          "Computer Use sessions can produce inactive, review-only workflow drafts from successful observed actions while preserving approval and secret placeholders.",
          "A shared failure contract classifies retryable limits, authentication and quota stops, repeated failures, and strategy changes consistently.",
        ],
      },
      {
        title: "Faster and steadier runtime",
        items: [
          "Long sessions use cursor pagination, MCP discovery is coalesced, extension runtimes dispose cleanly, and context references remain bounded and inspectable.",
          "High-certainty evidence tasks skip a redundant planner-model round while ambiguous design work keeps adaptive planning, and response-only synthesis streams provider tokens directly.",
          "Windows verification passed TypeScript, the production build, 369 repository checks, 57 universal-agentic checks, 23 enhancement checks, and 16 responsive UI checks.",
        ],
      },
    ],
  },
  {
    version: "1.4.1",
    date: "2026-08-01",
    title: "Grounded execution and release hardening",
    summary:
      "Planning stays on the requested product, capability claims stay evidence-bound, output contracts stay exact, and credentials stay redacted across the complete execution trail.",
    sections: [
      {
        title: "Grounded planning and output",
        items: [
          "Generic external-project requests stay focused on that product instead of inspecting the Disp8ch repository unless the operator explicitly asks about this app or its source.",
          "Explicit Return-section contracts preserve the requested order and section count while keeping non-trivial analysis model-led and evidence-grounded.",
          "Capability audits distinguish implemented, configured, registered, and callable tools, with implementation and dependency preflight before reporting readiness.",
        ],
      },
      {
        title: "Security and cross-tab reliability",
        items: [
          "Credential-shaped values are redacted from final answers, logs, workflow traces, persisted execution data, and exports.",
          "Hierarchy role resolution and root recovery, Council roster stability, transcript citations, dynamic-run timestamps, asynchronous route parameters, and single-model supervised runs received focused fixes.",
          "Next.js, Sharp, the MCP SDK, and affected transitive parser and archive packages now resolve to patched releases; fresh npm and pnpm audits report zero known vulnerabilities.",
          "Windows-native verification passed TypeScript, the production build, all 71 release suites, focused security, audit, routing, and synthesis regressions, and the complete live Build Week flow.",
        ],
      },
    ],
  },
  {
    version: "1.4.0",
    date: "2026-07-21",
    title: "Supervised delivery from meeting to verified result",
    summary:
      "Live discussions can become assigned, evidence-checked work and an operator-approved public result, with the complete outcome trail kept inspectable.",
    sections: [
      {
        title: "Supervised delivery",
        items: [
          "Supervised Runs resolve planner, implementer, and reviewer roles from one saved delivery policy plus the active Hierarchy context, then freeze the exact people and models into the run.",
          "A single callable model can safely fill all three roles with separate prompts and evidence; explicit per-run overrides still take priority.",
          "Acceptance contracts, bounded repair, real command and browser evidence, budgets, cancellation, human review, and exportable receipts keep completion claims accountable.",
        ],
      },
      {
        title: "Meetings and work trails",
        items: [
          "Consent-gated Live Sessions persist chunked transcripts, editable speakers, timestamp-cited answers, structured findings, and Delivery Briefs.",
          "Confirmed findings reuse existing Council, Board, Goal, Workflow, Memory, and supervised-run paths instead of creating a parallel task system.",
          "Activity leads with the achieved outcome while preserving the decision, ownership, proof, source, release, cost, next action, and complete event timeline.",
        ],
      },
      {
        title: "Projects, design, and publishing",
        items: [
          "Files Projects connect allowlisted repositories for secret-aware scanning, TypeScript structure, git impact analysis, cited questions, exact source ranges, local previews, and cross-tab handoffs.",
          "Design Studio stores a structured UI/UX plan alongside artifacts, validation, versions, element editing, and publishing.",
          "Design and Project outputs share one provider-neutral publishing lifecycle with validation gates, explicit confirmation, revocation, and idempotent feedback-to-revision proposals.",
        ],
      },
      {
        title: "Dependency security",
        items: [
          "Local embeddings and reranking now use the maintained Hugging Face Transformers.js package, while workflow conditions use an explicit allowlisted expression interpreter instead of an abandoned evaluator.",
          "WhatsApp moved to the maintained Baileys package, and Next.js, Drizzle, Nodemailer, Electron, MCP, WebSocket, and packaging dependencies moved to patched release lines.",
          "Both npm and pnpm report zero known vulnerabilities across production and development dependencies.",
        ],
      },
    ],
  },
  {
    version: "1.3.2",
    date: "2026-07-12",
    title: "Cyberdeck interface and cross-surface reliability",
    summary:
      "The operator UI has a clearer Cyberdeck HUD system, while WebChat, workflows, Council, and cross-tab handoffs are faster and more reliable.",
    sections: [
      {
        title: "Cyberdeck HUD",
        items: [
          "Dashboard, Hierarchy, Council, Workflows, Boards, WebChat, Settings, and shared navigation now use one responsive ink, paper, and signal-red interface system.",
          "Council court states fit long names and mobile screens, preserve selected options correctly, enforce participant deadlines, and respect reduced-motion preferences.",
          "README product screenshots now show the current interface while preserving the same demo scenarios and product story.",
        ],
      },
      {
        title: "WebChat and cross-tab work",
        items: [
          "Read-only research and inspection stay read-only after planning, while artifact length no longer forces the surrounding answer to become shallow.",
          "Agentic turns forward real streamed tokens and use bounded evidence, repository, learning, and design paths for more predictable completion times.",
          "Typed references and handoffs across agents, organizations, goals, Council, workflows, schedules, Boards, and source material remain inspectable before writes.",
        ],
      },
      {
        title: "Executable workflow contracts",
        items: [
          "Workflow design uses exact runtime node fields, enums, data paths, memory deduplication, retry controls, and approval boundaries.",
          "Conditional nodes inside loops execute only their selected branch for each item.",
          "Configured read-only failures can retry, while external sends remain non-retriable and require an explicit delivery-result gate.",
          "WebChat, split-text, and channel-status nodes now return the exact output aliases shown in the workflow catalog.",
        ],
      },
    ],
  },
  {
    version: "1.3.1",
    date: "2026-07-06",
    title: "Refactor and performance pass",
    summary:
      "Agent, workflow, document, router, tool, and website internals were slimmed down while preserving the tested app behavior.",
    sections: [
      {
        title: "Faster app lists",
        items: [
          "Agent and role reads now use short-lived caches with explicit invalidation after writes.",
          "Workflow, agent, role, and document list endpoints avoid loading heavy detail fields until a detail view needs them.",
          "Document summary responses keep excerpts lightweight while preserving full text for source search and detail pages.",
        ],
      },
      {
        title: "Smaller internals",
        items: [
          "Workflow templates were moved into a dedicated catalog so the workflows API route stays focused on request handling.",
          "Engine tools were split into domain catalogs while keeping the same exported tool surface.",
          "Channel router automation built-ins were extracted behind the same orchestrator entry point.",
        ],
      },
      {
        title: "Quality and website polish",
        items: [
          "Broad composition follow-ups now keep exact formatting and reject shallow technical rewrites.",
          "The marketing site now uses optimized Astro images, a dedicated social image, font preloads, and a single batched scroll handler.",
          "Verification covered release regression, live DeepSeek scripts, API timing, website checks, and paired comparison runs.",
        ],
      },
    ],
  },
  {
    version: "1.3.0",
    date: "2026-07-03",
    title: "Tab audit performance and UX",
    summary:
      "Workflow, Council, Chat, Hierarchy, Design Studio, and the app shell now have faster tab mechanics, clearer progress states, and several deterministic bug fixes.",
    sections: [
      {
        title: "Workflow and list performance",
        items: [
          "Workflow editor undo/redo now survives repeated add, undo, redo sequences and no longer lets no-op React Flow layout changes clear redo history.",
          "The workflow editor now uses narrow store selectors, memoized node styling, and memoized custom node components to reduce canvas re-renders during config edits.",
          "Workflow list cards now load server-computed summary rows by default, while full node/edge graphs are requested explicitly by the editor and duplicate flow.",
          "Card health checks are batched into one debugger request, and run badges refresh after execution completion polling.",
        ],
      },
      {
        title: "Council and costs",
        items: [
          "Failed model calls and unparseable council votes now abstain instead of counting as votes for the first option.",
          "Council template load/save uses controlled app state and dialogs instead of DOM checkbox toggles or browser prompts.",
          "The council UI now aligns option guidance with the service's 8-option cap and shows live round/vote progress while running.",
          "DeepSeek V4 Flash model IDs, including provider-prefixed IDs, now resolve to non-zero cost estimates.",
        ],
      },
      {
        title: "Chat, design, hierarchy, and shell polish",
        items: [
          "Chat markdown parsing and message rows are memoized so streaming one response does not reparse every historical assistant message.",
          "Design Studio code preview updates are debounced, assistant completion refreshes only the active project/artifact path when possible, and creation/error flows use in-app UI.",
          "Hierarchy extracted panels are memoized, empty organizations explain when registered agents are outside the active org, and loading-only next-step strips stay hidden until useful.",
          "The global websocket badge debounces transient down-state flashes, and the sidebar version label comes from package metadata.",
        ],
      },
    ],
  },
  {
    version: "1.2.0",
    date: "2026-06-30",
    title: "Richer computer control and in-place design editing",
    summary:
      "Computer use is faster and safer for native desktop inspection, risky actions surface as inline approvals, and Design Studio now supports in-place AI conversation plus direct visual element editing.",
    sections: [
      {
        title: "Computer use maturity",
        items: [
          "Native-window prompts such as \"the window titled X\" resolve to the exact visible window through a bounded read-only observation path.",
          "Credential entry and other risky computer actions create inline WebChat approvals tied to the exact stored action before anything mutates.",
          "Browser DOM tools are preferred for ordinary web-page content, while Cua remains focused on native apps, browser chrome, and operating-system UI.",
          "Install guidance now makes clear that Computer Use is not bundled into the default install; the Cua driver is only installed by explicit opt-in or later from Settings.",
        ],
      },
      {
        title: "Verification and evidence",
        items: [
          "Mutating desktop actions default to post-action verification so the assistant cannot claim completion without observable state.",
          "Unsupported browser or desktop-control claims are removed unless the turn has matching tool evidence.",
          "Windows-native DeepSeek comparison runs verified correct title-based native inspection in 15.9 seconds, with a 3-run stability loop at 13.1s, 11.4s, and 11.0s.",
        ],
      },
      {
        title: "Design Studio editing",
        items: [
          "A compact Design assistant now creates and revises artifacts in place while sharing the canonical WebChat session, history, model, and tools.",
          "The active artifact and version are attached automatically, and Comment mode can scope the next AI request to the selected element without exposing internal context in chat history.",
          "The existing Edit inspector now changes text, links, position, dimensions, spacing, typography, colors, borders, effects, opacity, flex, and grid settings for marked elements.",
          "Each structured edit creates one immutable artifact version and preserves nested markup and void image targets.",
          "Preview metadata now includes computed styles, geometry, and parent hierarchy, and edit-mode clicks cannot navigate artifact links.",
        ],
      },
      {
        title: "Notebook source work",
        items: [
          "Data Sources now explains the difference between the source library, curated notebooks, and global WebChat actions.",
          "Each notebook has an in-place assistant for source-specific follow-ups, while full WebChat remains available with a return link to the exact notebook.",
          "Notebook deep links open the Notebooks view directly, so memory reviews and cross-tab handoffs return to the right source bundle.",
        ],
      },
    ],
  },
  {
    version: "1.1.2",
    date: "2026-06-28",
    title: "Computer use beta, Kanban blocks, and workflow hardening",
    summary:
      "Computer use is wired through a guarded Cua beta path, Kanban blocks escalate with human-in-the-loop recovery, Design Studio intake is clearer, and model routing/workflow templates have stronger release coverage.",
    sections: [
      {
        title: "Computer use beta",
        items: [
          "Computer use tools are exposed to WebChat through a provider-neutral Cua adapter, with observe-only reads separated from mutating actions.",
          "Credential entry, payments, sends, destructive controls, settings changes, terminal/code actions, and unknown targets require approval before execution.",
          "Doctor uses the driver's own health report when available, settings show concrete install steps, and the first-install scripts can opt into the optional driver.",
        ],
      },
      {
        title: "Boards, Design Studio, and templates",
        items: [
          "Kanban blocked tasks now carry typed block reasons, recurrence counts, Attention Center escalation, recovery actions, and a Needs human filter.",
          "Design Studio now starts from four clear paths: brief, screenshot/mockup, HTML/source import, or template, backed by recipe packs and design-system tokens.",
          "All workflow templates are covered by a live smoke that cleans up after itself, and the support-triage template now verifies the human-review send boundary without sending automatically.",
        ],
      },
      {
        title: "Routing and release safety",
        items: [
          "Smart routing now respects model priority, preserves local model tags with separators, and uses the selected route's own API key and base URL.",
          "Background learning follows model priority before cost, so a lower-priority local endpoint is not selected just because it is free.",
          "Chat answers now remove unsupported claims about browser or desktop actions unless matching tool evidence exists for that turn.",
        ],
      },
    ],
  },
  {
    version: "1.1.1",
    date: "2026-06-24",
    title: "Workflow guardrails, reviewable memory, and OAuth setup",
    summary:
      "Workflow side effects now use a canonical approval boundary, durable memory proposals are reviewable and scope-safe, and first-model setup docs cover API keys, local models, Claude account OAuth, and optional Codex CLI delegation.",
    sections: [
      {
        title: "Workflow approval boundary",
        items: [
          "Every material workflow side effect is classified by one canonical effect model and checked immediately before its handler runs, including loops, retries, partial runs, sub-workflows, and dynamic runs.",
          "HTTP, SQL, git, system command, clipboard, document, scheduler, and board actions are classified from their actual configuration so read, write, external, destructive, and unknown effects get the correct policy.",
          "Durable approval grants are hash-bound to the exact workflow version, node, target, and payload, expire, are claimed once, and recheck policy before execution.",
          "Tools called inside AI Agent nodes inherit the workflow effect policy, so nested browser mutations, sends, HTTP writes, and destructive tools cannot bypass the workflow boundary.",
        ],
      },
      {
        title: "Workflow memory scope",
        items: [
          "New workflow nodes default to this-workflow memory, with agent-wide memory only when explicitly selected.",
          "Memory visibility is derived from runtime context before ranking, never from model-provided arguments.",
          "The AI Agent node can run with no durable memory, this-workflow memory, or full agent memory; this-workflow and no-durable modes exclude agent-wide MEMORY.md.",
          "Security audit now reports unknown-effect nodes, legacy agent-wide workflow memory, and unattended external sends without an approval policy.",
        ],
      },
      {
        title: "Reviewable memory candidates",
        items: [
          "WebChat learning, workflow results, Board tasks, Council verdicts, and notebook findings can create evidence-linked memory candidates instead of silently changing durable memory.",
          "Candidates stay out of retrieval until the operator applies them in Memory Explorer. Applying uses the same scoped atomic write path as direct memory, so workflow-private memory remains private.",
          "Duplicate candidates can reinforce an existing entry. Potentially conflicting facts or preferences are flagged for an explicit Keep both, Replace, Mark superseded, or Reject decision.",
          "Candidate reviews show the source, scope, evidence, an exact write preview, and an audit trail. WebChat candidates preserve the originating agent scope.",
        ],
      },
      {
        title: "Model setup docs",
        items: [
          "The README now explains the four first-model setup paths: online API key, local AI, Claude account OAuth, and Codex account sign-in.",
          "Help & Docs includes separate setup cards for Claude Code OAuth and Codex CLI sign-in, including what each path is for and how to test it safely.",
          "The public-release validator allows intentional Codex OAuth documentation while still rejecting private backend markers, local auth state, databases, and credential-shaped values.",
        ],
      },
    ],
  },
  {
    version: "1.1.0",
    date: "2026-06-23",
    title: "Local model intelligence and governed tools",
    summary:
      "Hardware-aware local model setup, governed MCP execution, stronger browser navigation, and a more rigorous public release process.",
    sections: [
      {
        title: "Local model setup",
        items: [
          "Check this PC now discovers installed GGUF files and local runtimes, reports hardware evidence, and recommends separate quality, balanced, and speed lanes.",
          "GGUF metadata and native llama.cpp fit evidence distinguish dense and MoE models, full-GPU fit, hybrid offload, memory risk, and already-loaded models.",
          "Already-running llama-server recommendations now use one concise readiness message instead of repeating status text and launch commands on every card.",
          "Successful connection tests can record measured calibration and show non-blocking model-fit advice without downloading, starting, or replacing a model automatically.",
        ],
      },
      {
        title: "MCP governance",
        items: [
          "MCP servers can be scoped to specific agents or organizations, and the same scope rules cover discovery and execution.",
          "Open, guarded, and strict postures control approval behavior without bypassing scope or the human floor for write and unknown tools.",
          "Pending MCP calls redact arguments, recheck scope before execution, run once, return results to the originating session, and appear in Attention Center.",
        ],
      },
      {
        title: "Design and WebChat reliability",
        items: [
          "Design requests containing feature cards or follow-up wording now remain in the Design Studio route instead of being mistaken for board work.",
          "Natural requests for browser navigation and other tool families now reach the agent tool loop instead of being mistaken for workflows or app-action plans.",
          "Browser navigation now presents compact semantic headings, articles, and list items before page chrome while preserving visible page order for local models.",
          "Single XML-style tool elements are detected before they can appear as user-facing WebChat answers.",
          "A paired live design run produced a persistent, responsive HTML artifact with preview, source, validation, and version history.",
        ],
      },
      {
        title: "Documentation and release quality",
        items: [
          "Help & Docs now includes this permanent, collapsible release history and links to the repository changelog.",
          "The README now explains the local model recommender as a simple Speed, Balanced, or Quality choice for non-technical users.",
          "The public exporter now includes the changelog and the release-note and tool-markup regression suites.",
          "The Windows-native release aggregate covers desktop, memory, automation, async delegation, MCP, model-fit, workflow, and public-release contracts.",
        ],
      },
    ],
  },
  {
    version: "1.0.0",
    date: "2026-06-23",
    title: "Initial public release",
    summary:
      "A local-first AI workspace that connects chat, agents, workflows, memory, source material, decisions, and tracked work.",
    sections: [
      {
        title: "Chat and agent work",
        items: [
          "Agentic WebChat can inspect app state, use tools, work across tabs, and return background-agent results to the same session.",
          "Short follow-up transformations reuse the active conversation and configured model without requiring a coding-account fallback.",
          "Work Monitor, Activity, attention notifications, and watch windows expose long-running work without blocking the main chat.",
        ],
      },
      {
        title: "Local and hosted models",
        items: [
          "Onboarding supports direct hosted providers, OpenRouter, Ollama, LM Studio, llama.cpp, vLLM, SGLang, and compatible endpoints.",
          "Check this PC reports CPU, RAM, GPU, and VRAM, then recommends quality, balanced, and speed lanes from installed or verified models.",
          "The advisor reads GGUF metadata, exact Ollama tags, native llama.cpp fit estimates, live calibration, and already-loaded local models.",
        ],
      },
      {
        title: "Workflows and operations",
        items: [
          "Visual workflows include templates, typed nodes, schedules, signed webhooks, approvals, replay, versions, queues, and run history.",
          "Boards, Hierarchy, Council, Dynamic Runs, and research departments turn requests into owned, auditable multi-agent work.",
          "Usage, costs, metrics, logs, Maintenance, and the Attention Center surface health, failures, and action needed.",
        ],
      },
      {
        title: "Knowledge and capabilities",
        items: [
          "Data Sources supports uploads, crawls, notebooks, notes, generated outputs, citations, and handoff into other tabs.",
          "Memory supports local embeddings, keyword fallback, reviewable learning, atomic updates, and cross-session recall.",
          "Skills, extensions, and MCP servers can be inspected, security-scanned, and scoped to agents or organizations.",
        ],
      },
      {
        title: "Design and desktop",
        items: [
          "Design Studio creates persistent HTML artifacts with uploads, preview, source editing, versions, validation, and export.",
          "The desktop shell adds hardened navigation, native notifications, command shortcuts, deep links, work monitoring, and database import.",
          "Update downloads remain checksum-gated; public installer signing and notarization are documented release-infrastructure steps.",
        ],
      },
      {
        title: "Security and release quality",
        items: [
          "Provider secrets use references and redaction, sensitive API routes require operator access, and mutating actions keep approval boundaries.",
          "Public-release export excludes databases, credentials, memories, auth state, generated user data, and private comparison artifacts.",
          "Windows-native release regressions cover desktop security, memory, automation, agent delegation, MCP, model fit, and workflow contracts.",
        ],
      },
    ],
  },
];

export const latestRelease = releaseNotes[0];
