/**
 * Best-effort graph workflow feedback for tool memory and the outcome store.
 * (Source: Issue #1174)
 */

import { createLogger, getTimeProvider, getRandomProvider } from '../../core/index.js';
import {
  getOutcomeStore,
  categorizeOutcomeErrorMessage,
} from '../../orchestration/outcomes/index.js';
import { resolveOutcomeCategory } from '../../orchestration/outcomes/outcome-types.js';
import { getToolMemory } from './tool-memory.js';
import type { RunGraphWorkflowResponse } from './run-graph-workflow.js';

const graphLogger = createLogger({ tool: 'run-graph-workflow' });

/**
 * Maps a workflow name to the outcome's category fields. A name with no
 * security/audit/review signal carries no category, so the row is marked
 * defaulted rather than filed as measured code generation (#6549).
 */
function workflowToCategory(workflow: string): ReturnType<typeof resolveOutcomeCategory> {
  if (workflow.includes('security') || workflow.includes('audit')) {
    return resolveOutcomeCategory('security_review');
  }
  if (workflow.includes('review')) return resolveOutcomeCategory('code_review');
  return resolveOutcomeCategory(undefined);
}

/** Records graph workflow result to memory and outcome store. Best-effort. */
export function recordGraphWorkflowResult(result: RunGraphWorkflowResponse): void {
  const succeeded = result.status === 'completed';
  try {
    const memory = getToolMemory();
    if (succeeded) {
      memory.recordTask({
        approach: `Graph workflow: ${result.workflow} (${String(result.nodesExecuted)} nodes)`,
        challenges: [],
        durationMs: result.durationMs,
      });
      memory.recordLearning({
        pattern: `graph_workflow → ${result.workflow}`,
        context: `nodes=${String(result.nodesExecuted)} duration=${String(result.durationMs)}ms`,
        confidence: 0.8,
        source: 'manual',
      });
    } else {
      memory.recordError({
        error: `Graph workflow ${result.workflow} failed: ${result.error ?? 'unknown'}`,
        solution: 'Check workflow inputs and node handlers',
        filePattern: 'mcp/tools/run-graph-workflow',
      });
    }
  } catch (error: unknown) {
    graphLogger.debug('Failed to record graph result', { error: String(error) });
  }
  try {
    const store = getOutcomeStore();
    store.append({
      id: `graph-${String(getTimeProvider().now())}-${getRandomProvider().random().toString(36).slice(2, 8)}`,
      // #5020: NOT `DEFAULT_CLI`. This tool does not know which CLI served the
      // work — the model field below is a synthetic label, not a model id — and
      // hardcoding 'claude' credited or debited claude for every run, poisoning
      // the same routing learner #5003 fixed in the feedback bridge.
      // `'unknown'` is the schema's own unattributed value, and the bandit's
      // warm-start already partitions it out (#4935) instead of replaying it.
      cli: 'unknown',
      ...workflowToCategory(result.workflow),
      model: 'graph-workflow',
      success: succeeded,
      durationMs: result.durationMs,
      timestamp: new Date().toISOString(),
      source: 'manual',
      ...(!succeeded && result.error !== undefined
        ? {
            failureCategory: categorizeOutcomeErrorMessage(result.error),
            errorMessage: result.error.slice(0, 500),
          }
        : {}),
    });
  } catch (storeErr: unknown) {
    graphLogger.debug('Failed to record outcome to store', {
      error: storeErr instanceof Error ? storeErr.message : String(storeErr),
    });
  }
}
