import { describe, expect, it } from 'vitest';

import { ApplicationError } from '@core/application/common/application-error.js';
import { MissingCapabilitySecretError } from '@core/application/mcp/mcp-server-materialization.js';
import {
  browserMcpError,
  MCP_ROUTE_MESSAGES,
} from '@core/control/server/routes/browser-mcp-error-messages.js';

const cases: Array<[string, unknown, number, RegExp]> = [
  [
    'duplicate name',
    new ApplicationError('CONFLICT', 'MCP server already exists: cedar'),
    409,
    /^A tool server named cedar already exists\. Open it from Tools, or choose another name\.$/,
  ],
  [
    'disabled name',
    new ApplicationError(
      'CONFLICT',
      'MCP server is disabled: cedar. Revalidate and reconnect it instead.',
    ),
    409,
    /named cedar is turned off\. .*turn it back on/,
  ],
  [
    'not found',
    new ApplicationError('NOT_FOUND', 'MCP server not found: mcp:123'),
    404,
    /no longer exists\. Reload the page/,
  ],
  [
    'not active when testing',
    new ApplicationError(
      'INVALID_REQUEST',
      'MCP server must be active before testing: mcp:123',
    ),
    409,
    /turned off\. Turn it back on/,
  ],
  [
    'not active when attaching',
    new ApplicationError(
      'INVALID_REQUEST',
      'MCP server must be active before binding: mcp:123',
    ),
    409,
    /turned off\. Turn it back on/,
  ],
  [
    'invalid address',
    new ApplicationError(
      'INVALID_REQUEST',
      'MCP server URL must use https unless it targets a loopback IP over http.',
    ),
    400,
    /address is not valid\. Use a full https/,
  ],
  [
    'private address',
    new ApplicationError(
      'INVALID_REQUEST',
      'MCP server URL must not target private, loopback, link-local, or metadata addresses.',
    ),
    400,
    /^This server address is on a private network\. Use a public address\.$/,
  ],
  [
    'address on the egress denylist',
    new ApplicationError(
      'FORBIDDEN',
      'Network access denied: MCP server console-preview host records.example.com:443 matches the egress denylist.',
    ),
    403,
    /^This server address is blocked by your network rules\. Choose another address\.$/,
  ],
  [
    'address that does not resolve',
    new ApplicationError(
      'INVALID_REQUEST',
      'MCP server hostname did not resolve to a public address.',
    ),
    400,
    /^Gantry could not find this server address\. Check that it is spelled right and reachable from the internet\.$/,
  ],
  [
    'private address after lookup',
    new ApplicationError(
      'INVALID_REQUEST',
      'MCP server hostname must resolve only to public routable addresses.',
    ),
    400,
    /private network/,
  ],
  [
    'raw secret in config',
    new Error(
      'config.headers.authorization looks like a raw secret. Use credentialRefs instead.',
    ),
    400,
    /password or key\. Remove it and use a saved login/,
  ],
  [
    'bad tool pattern',
    new ApplicationError('INVALID_REQUEST', 'Invalid MCP tool pattern: a b'),
    400,
    /tool names is not valid/,
  ],
  [
    'unreachable server',
    new Error('connect ECONNREFUSED 203.0.113.4:443'),
    502,
    /could not reach this tool server\. Check that it is running/,
  ],
  [
    'login missing',
    new MissingCapabilitySecretError(['RECORDS_TOKEN']),
    400,
    /needs a login that is not saved yet\. Add the login/,
  ],
  [
    'changed during a write',
    new ApplicationError(
      'CONFLICT',
      'MCP server changed before binding completed: mcp:123',
    ),
    409,
    /changed while you were working\. Reload the page/,
  ],
  [
    'employee is paused',
    new ApplicationError(
      'INVALID_REQUEST',
      'Agent must be active before binding: agent:one',
    ),
    409,
    /employee is paused/,
  ],
  [
    'unknown error',
    new TypeError('Cannot read properties of undefined (reading "x")'),
    500,
    /^Something went wrong with this tool server\. Try again, and check Diagnostics if it keeps happening\.$/,
  ],
];

describe('tool server errors in plain words', () => {
  it.each(cases)('maps %s', (_name, error, status, message) => {
    const mapped = browserMcpError(error);
    expect(mapped.status).toBe(status);
    expect(mapped.message).toMatch(message);
  });

  it('never shows ids, codes or class names', () => {
    const messages = [
      ...cases.map(([, error]) => browserMcpError(error).message),
      ...Object.values(MCP_ROUTE_MESSAGES),
    ];
    for (const message of messages) {
      expect(message).not.toMatch(/mcp:|[A-Z_]{6,}|Error/);
    }
  });
});
