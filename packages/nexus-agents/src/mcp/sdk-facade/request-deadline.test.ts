import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { withMcpRequestDeadline } from './request-deadline.js';

describe('MCP total request deadline with the pinned SDK', () => {
  it.each([false, true])(
    'isolates the deadline from progress resets (independent signal %s)',
    async (bounded) => {
      vi.useFakeTimers();
      const client = new Client({ name: 'deadline-test', version: '1' });
      const server = new McpServer({ name: 'deadline-test', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const progress = vi.fn();
      const cancelled = vi.fn();
      server.registerTool(
        'slow',
        { inputSchema: { unused: z.string().optional() } },
        async (_args, extra) =>
          new Promise((resolve) => {
            const progressTimer = setTimeout(() => {
              void extra.sendNotification({
                method: 'notifications/progress',
                params: { progressToken: extra._meta?.progressToken ?? '', progress: 1 },
              });
            }, 600);
            const replyTimer = setTimeout(() => {
              resolve({ content: [{ type: 'text', text: 'late' }] });
            }, 1_000);
            extra.signal.addEventListener(
              'abort',
              () => {
                cancelled();
                clearTimeout(progressTimer);
                clearTimeout(replyTimer);
                resolve({ content: [] });
              },
              { once: true }
            );
          })
      );
      try {
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        const request = (signal?: AbortSignal): ReturnType<Client['callTool']> =>
          client.callTool({ name: 'slow', arguments: {} }, undefined, {
            timeout: 700,
            maxTotalTimeout: 800,
            resetTimeoutOnProgress: true,
            onprogress: progress,
            ...(signal !== undefined && { signal }),
          });
        const result = bounded ? withMcpRequestDeadline(800, undefined, request) : request();
        const outcome = result.then(
          (response) => ({ response }),
          (error: unknown) => ({ error })
        );
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await outcome).toMatchObject(
          bounded
            ? { error: { name: 'TimeoutError' } }
            : { response: { content: [{ text: 'late' }] } }
        );
        expect(progress).toHaveBeenCalledOnce();
        expect(cancelled).toHaveBeenCalledTimes(bounded ? 1 : 0);
      } finally {
        await client.close();
        await server.close();
        vi.useRealTimers();
      }
    }
  );
});
