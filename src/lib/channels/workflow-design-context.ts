import { buildWorkflowNodeCatalogResult } from "@/lib/channels/workflow-node-catalog";

/** Sections a workflow design answer is asked to contain, in order. */
export const WORKFLOW_DESIGN_REQUIRED_SECTIONS = [
  "Trigger",
  "Topology",
  "Nodes",
  "Data Flow",
  "Scoring And Dedupe Logic",
  "Error Handling",
  "Risks",
  "Tests",
  "Rollout And Observability",
  "Confirmation Boundary",
  "Acceptance Criteria",
];

export type WorkflowDesignContext = {
  /** Full reference block handed to the model. It is instructions plus a catalogue, never an answer. */
  text: string;
  /** The rules part of `text`. This is what must never be echoed back to the user. */
  instructions: string;
  /** The node catalogue part of `text`. A faithful design may name entries from it. */
  catalog: string;
};

/**
 * Model-facing context for a read-only workflow design request: exact runtime rules plus the node
 * catalogue. This is reference material for the model, not a user-facing answer.
 */
export function buildWorkflowDesignContext(message: string): WorkflowDesignContext {
  const catalog = buildWorkflowNodeCatalogResult("all");
  const instructions = [
    "# Read-only workflow design context",
    `User request: ${String(message || "").trim().slice(0, 800)}`,
    "Nothing has been created, saved, scheduled, sent, or executed.",
    "Use only the exact node types and config fields below. Select the smallest topology that satisfies the request, explain each edge and data mapping, identify persistent side effects separately from external reads, and include failure handling and focused tests.",
    "Runtime constraints: parallel-agents runs configured LLM workers concurrently up to maxParallel. Its workers cannot contain rss-read, http-request, run-code, error-handler, or other workflow subnodes. Never place workflow nodes inside a parallel-agents worker. For several known feeds/URLs, draw separate rss-read/http-request graph branches directly and join them with merge. Ordinary ready graph nodes currently execute serially, so those branches add structure but do not reduce wall-clock time.",
    "Use merge with mergeMode=wait-all and outputShape=array (or by-node-id/by-label when downstream needs identity) to join all upstream branches. Do not set requiredSources with wait-all; requiredSources is only valid with mergeMode=wait-required. outputShape must be one of merged-object, by-node-id, by-label, or array, never a JSON object/schema. Use aggregate to collect loop/items, not to synchronize unrelated branches.",
    "merge with outputShape=array outputs {items: [branchOutputA, branchOutputB, ...]}; it does not flatten nested RSS item arrays. A downstream run-code node must explicitly flatten branchOutput.items and retain source identity.",
    "Immediate-upstream data is passed directly. A run-code immediately after merge reads input.items (not input.result.items). A run-code immediately after loop reads input.collected/input.itemCount/input.failureCount (not input.loopOutput or loop.output). Only an upstream run-code wraps its assigned value under input.result.",
    "Use rss-read fields url, limit, sinceHours, and timeoutMs. Never use maxItems. Use loop fields sourcePath/maxIterations/concurrency/onItemError and its body/output handles.",
    "rss-read outputs items with title, link, publishedAt, summary, and id. Do not rename those runtime fields to description, pubDate, or guid without an explicit run-code normalization step.",
    "A loop body starts from the loop body handle and is executed for each item. Do not draw an edge from the body back to the loop. Connect the loop output handle to nodes that should run once after all items finish. Keep summary/delivery nodes outside the body subgraph.",
    "Persistent deduplication requires an explicit memory-recall node before run-code; run-code cannot query memory implicitly. memory-recall outputs memories, count, and memoriesText, not results. Use memory-recall mode search or gpt and memoryAccess workflow or agent. Use memory-store extractMode manual, type fact/preference/note, memoryAccess workflow/agent, and reviewBeforeSaving off/on. Never invent exact, dedup, readWrite, false, or true as values for those enum fields.",
    "For batch deduplication, use: source read -> run-code normalize -> memory-recall with a stable prefix query -> second run-code that compares normalized IDs with memories/memoriesText and outputs newItems -> loop over only newItems. Do not query memory with an interpolated array, compare only recall/item counts, or send unfiltered source items into the loop.",
    "The recall query and stored content must share the same durable prefix across days, for example query processed-cve: and store processed-cve:<CVE_ID>. For a request about each new CVE, deduplicate on the CVE ID alone; do not include publishedAt in the identity key because reposts/updates must not create duplicate tasks. Never scope the recall query to today's date. Retention is a separate cleanup policy, not a change to the lookup prefix.",
    "run-code returns only {result, error}; it does not automatically preserve upstream input. In a normalize -> memory-recall -> dedupe chain, the dedupe code reads normalized data from input.result and recalled text from input.memoriesText, then assigns result={newItems: ...}. Downstream templates/context paths use run.result.newItems or {{run.result.<field>}}.",
    "if-else.condition is a safe expression over upstream fields. Do not put JavaScript or comparisons inside {{...}} template placeholders. A loop over an empty newItems array already handles the no-new-items case, so avoid an unnecessary pre-loop if-else.",
    "loop.sourcePath is a runtime context path without a $. prefix, for example run.result.newItems for the latest run-code result. onItemError must be stop, skip, or collect; continue is invalid.",
    "Inside a loop body, templates must reference the current item as {{loop.item.<field>}} (plus {{loop.index}}/{{loop.total}} when needed). Never use {{item.<field>}}, which is not a runtime context alias.",
    "If the design promises persistent deduplication, show memory-store in the actual topology and data-flow edges; never leave it as an unshown note. Place it after a verified successful downstream action so a failed delivery/task creation is not marked processed.",
    "loop already outputs itemCount, successCount, failureCount, collected, and errors. Connect its output handle directly to the summary node unless an additional real transformation is needed; do not add aggregate merely to wrap the loop output.",
    "The topology must include every node needed for the claimed behavior. Do not omit nodes or edges for brevity.",
    "Preserve the user's exact source count and cardinality. If the request says one RSS feed, design one feed; if it says three status pages, design exactly three source branches. Do not add illustrative extra sources to the primary topology.",
    "Board priority values are low, medium, high, and urgent; never use critical as a board priority. Board status values are inbox, in_progress, review, done, and blocked; never use open.",
    "Retries are per-node runtime fields. Read-only RSS/HTTP nodes enter the retry path when they throw or return an error payload. error-handler only routes an incoming error payload; its config does not retry the upstream node. Send handlers can return sent=false/error without throwing, and ambiguous external sends must not be blindly retried. Gate their output with if-else condition sent == true. On the true branch persist processed IDs; on the false branch do not persist them and surface the failure. Do not claim atomic memory writes unless a source proves them.",
    "For a batch digest, format/assemble all new items, send the digest, verify sent == true, and only then memory-store the processed ID batch using a stable prefix. Do not memory-store each incident before the terminal digest delivery succeeds.",
    "The loop/body and summary data must carry IDs through delivery: have each formatted loop result include both id and text; have the summary run-code return result={subject,digestBody,processedIds,processedContent}, where processedContent is the already-prefixed newline string for memory. Configure send-email from {{run.result.subject}}/{{run.result.digestBody}}; after the sent == true gate, configure memory-store manualContent={{run.result.processedContent}}. The send node does not preserve those fields, but it does not overwrite the run context.",
    "Template placeholders resolve paths only. Never put JavaScript such as .map()/.join() inside {{...}}. Compute transformed strings in run-code and expose a simple run.result field.",
    "Do not use an undefined {{date}} template. Build any dated subject inside the summary run-code (Date is available in the sandbox) and expose it as run.result.subject, or omit the date.",
    "RSS reads and HTTP GET are external reads, not mutations. Board create/update, memory-store, send-* delivery, write-file, and remote-write HTTP methods are persistent side effects. run-code is sandboxed local computation; do not label it an external mutation by itself.",
    "A design-only answer must not claim anything was saved, activated, scheduled, sent, or executed. Treat save/activate and first execution as later operator boundaries; do not invent a rule that scheduled runs bypass confirmation.",
  ].join("\n\n");
  return { text: `${instructions}\n\n${catalog}`, instructions, catalog };
}
