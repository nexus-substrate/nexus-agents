/**
 * The name shown to a person for a CLI tool slot.
 *
 * The slot id is an identifier: it appears in configuration, in
 * `NEXUS_DISABLED_CLIS` and in stored routing outcomes, and does not change
 * here. The `gemini` slot runs the Antigravity binary (`agy`), so its label
 * says so. Messages that quote the slot id itself keep the id.
 */

import type { CliNameLiteral } from '../config/model-capabilities-types.js';
import { capitalize } from '../utils/text-utils.js';

const LABELS: Partial<Record<CliNameLiteral, string>> = {
  gemini: 'Antigravity (agy)',
};

/** Label for a tool heading or list row, for example `Claude CLI`. */
export function cliToolLabel(cli: CliNameLiteral): string {
  return LABELS[cli] ?? `${capitalize(cli)} CLI`;
}
