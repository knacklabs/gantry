// Test audit: the listing rules of listMcpToolsForConfig, which both the
// saved-server route and the connect dialog's preview route use. New;
// closest none. The MCP client is the real SDK client; only the transport
// is replaced, by an in-memory link to a real SDK server or by a transport
// that answers like a server behind a login.
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it, vi } from 'vitest';

import { ApplicationError } from '@core/application/common/application-error.js';
import {
  listMcpToolsForConfig,
  type McpToolListingInput,
} from '@core/application/mcp/mcp-server-tool-discovery.js';
import { MCP_TOOL_PROXY_CLIENT_ADAPTERS } from '@core/application/mcp/mcp-tool-proxy-connection.js';

const loopbackUrl = 'http://127.0.0.1:43123/mcp';

type ToolsAnswer = Array<{ name: string; description?: string }> | 'hang';

/** A real SDK server reached over an in-memory transport. */
function serverTransport(answer: ToolsAnswer): Transport {
  const server = new Server(
    { name: 'fixture', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, () =>
    answer === 'hang'
      ? new Promise<never>(() => undefined)
      : {
          tools: answer.map((tool) => ({
            ...tool,
            inputSchema: { type: 'object' as const },
          })),
        },
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  void server.connect(serverSide);
  return clientSide;
}

/** A transport whose server answers every request with HTTP 401. */
function loginWallTransport(): Transport {
  return {
    start: async () => undefined,
    close: async () => undefined,
    send: async () => {
      throw new StreamableHTTPError(401, 'Unauthorized');
    },
  };
}

function harness(transport: () => Transport) {
  const clients: Array<{ close: ReturnType<typeof vi.fn> }> = [];
  const adapters = {
    createClient: (onToolsChanged: () => void) => {
      const client =
        MCP_TOOL_PROXY_CLIENT_ADAPTERS.createClient(onToolsChanged);
      const realClose = client.close.bind(client);
      const close = vi.fn(realClose);
      clients.push({ close });
      return Object.assign(client, { close });
    },
    createHttpTransport: transport,
    createSseTransport: transport,
  } as unknown as NonNullable<McpToolListingInput['adapters']>;
  return { adapters, clients };
}

function list(
  overrides: Partial<McpToolListingInput> & Pick<McpToolListingInput, 'config'>,
) {
  return listMcpToolsForConfig({
    appId: 'app-one' as never,
    credentialRefs: [],
    egressDenylist: [],
    ...overrides,
  });
}

describe('listing a tool server before it is connected', () => {
  it('lists the tools of a loopback http server and closes its client', async () => {
    const { adapters, clients } = harness(() =>
      serverTransport([
        { name: 'get-sum', description: 'Return the sum of a and b.' },
        { name: 'echo' },
      ]),
    );

    const result = await list({
      config: { transport: 'http', url: loopbackUrl },
      adapters,
    });

    expect(result).toEqual({
      status: 'listed',
      tools: [
        { name: 'get-sum', description: 'Return the sum of a and b.' },
        { name: 'echo' },
      ],
      truncated: false,
    });
    expect(clients).toHaveLength(1);
    expect(clients[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('keeps truncated when the server lists more tools than one page holds', async () => {
    const many = Array.from({ length: 201 }, (_, index) => ({
      name: `tool_${index}`,
    }));
    const { adapters } = harness(() => serverTransport(many));

    const result = await list({
      config: { transport: 'http', url: loopbackUrl },
      adapters,
    });

    expect(result.status).toBe('listed');
    expect(result.truncated).toBe(true);
    expect(result.tools).toHaveLength(200);
  });

  it('gives unreachable when listing times out, and still closes the client', async () => {
    const { adapters, clients } = harness(() => serverTransport('hang'));

    const result = await list({
      config: { transport: 'http', url: loopbackUrl },
      adapters,
      timeoutMs: 200,
    });

    expect(result).toEqual({
      status: 'unreachable',
      tools: [],
      truncated: false,
    });
    expect(clients).toHaveLength(1);
    expect(clients[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('gives needs_login when the server answers 401', async () => {
    const { adapters } = harness(loginWallTransport);

    const result = await list({
      config: { transport: 'http', url: loopbackUrl },
      adapters,
    });

    expect(result.status).toBe('needs_login');
  });

  it.each([
    {
      name: 'a local-process server gives local_process',
      input: {
        config: {
          transport: 'stdio_template' as const,
          templateId: 'npx-package',
          args: ['@example/records'],
        },
      },
      status: 'local_process',
    },
    {
      name: 'a credential mapping with no login gives needs_login',
      input: {
        config: { transport: 'http' as const, url: loopbackUrl },
        credentialRefs: [
          {
            name: 'RECORDS_TOKEN',
            target: 'header' as const,
            key: 'Authorization',
          },
        ],
      },
      status: 'needs_login',
    },
  ])('$name without contacting the server', async ({ input, status }) => {
    const { adapters, clients } = harness(() => serverTransport([]));

    const result = await list({ ...input, adapters });

    expect(result).toEqual({ status, tools: [], truncated: false });
    expect(clients).toHaveLength(0);
  });

  it.each([
    {
      name: 'a host that resolves to a private address',
      input: {
        config: {
          transport: 'http' as const,
          url: 'https://records.example.com/mcp',
        },
        lookupHostname: async () => [
          { address: '10.0.0.5', family: 4 as const },
        ],
      },
      message: /public/,
    },
    {
      name: 'a host on the egress denylist',
      input: {
        config: { transport: 'http' as const, url: loopbackUrl },
        egressDenylist: ['127.0.0.1'],
      },
      message: /egress denylist/,
    },
  ])('refuses $name before it creates a client', async ({ input, message }) => {
    const { adapters, clients } = harness(() => serverTransport([]));

    const listing = list({ ...input, adapters });

    await expect(listing).rejects.toBeInstanceOf(ApplicationError);
    await expect(listing).rejects.toThrow(message);
    expect(clients).toHaveLength(0);
  });
});
