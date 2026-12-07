/** Reports resolved MCP operation class defaults without guessing client settings. */
import {
  describeClassGuard,
  OPERATION_CLASSES,
  type OperationClassName,
} from '../config/timeouts.js';

import { formatMcpClientLine } from './doctor-mcp-client.js';
import type { DoctorResult } from './doctor.js';

export function formatMcpModeDetails(result: DoctorResult): string[] {
  return [formatMcpClientLine(result), ...formatMcpTimeoutLines()];
}

export function formatMcpTimeoutLines(): string[] {
  const classes = Object.keys(OPERATION_CLASSES) as OperationClassName[];
  return [
    '  Timeout defaults by operation class (explicit and per-tool overrides take precedence)',
    ...classes.map((name) => {
      const guard = describeClassGuard(name);
      const source = guard.overrideEnvVar ?? 'class default';
      const cap = guard.clampedByCeiling
        ? `, limited by cap after ${guard.clampCause ?? 'resolution'}`
        : '';
      return `    ${name} ${String(guard.effectiveMs)}ms (base: ${source}, requested ${String(guard.requestedMs)}ms, cap ${String(guard.ceilingMs)}ms${cap})`;
    }),
    '    Client deadline and progress reset policy are unknown to the server',
  ];
}
