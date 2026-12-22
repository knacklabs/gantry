import { ApplicationError } from '../../../application/common/application-error.js';
import { MissingCapabilitySecretError } from '../../../application/mcp/mcp-server-materialization.js';

/** A tool server error as the Console shows it: plain words and a next step. */
export interface BrowserMcpError {
  status: number;
  code: string;
  message: string;
}

/** Fixed sentences for the checks the routes make themselves. */
export const MCP_ROUTE_MESSAGES = {
  notFound:
    'This tool server no longer exists. Reload the page to see the current list.',
  invalidConnect:
    'Some of the server details are missing or not valid. Check the name and address, then try again.',
  invalidRequest:
    'Gantry could not read this request. Reload the page and try again.',
  chooseEmployees: 'Choose one or more employees to attach.',
  tooManyEmployees:
    'You can attach up to 100 employees at a time. Attach the rest in another step.',
  toolNames: 'Send a list of tool names.',
  unknown:
    'Something went wrong with this tool server. Try again, and check Diagnostics if it keeps happening.',
} as const;

type Rule = {
  test: RegExp;
  status: number;
  code: string;
  message: (match: RegExpMatchArray) => string;
};

const STALE = 'Reload the page and try again.';

const RULES: readonly Rule[] = [
  {
    test: /^MCP server already exists: (.+)$/,
    status: 409,
    code: 'CONFLICT',
    message: ([, name]) =>
      `A tool server named ${name} already exists. Open it from Tools, or choose another name.`,
  },
  {
    test: /^MCP server is disabled: ([^.\s]+)\./,
    status: 409,
    code: 'CONFLICT',
    message: ([, name]) =>
      `A tool server named ${name} is turned off. Open it from Tools and turn it back on, or choose another name.`,
  },
  {
    test: /^MCP server not found/,
    status: 404,
    code: 'NOT_FOUND',
    message: () => MCP_ROUTE_MESSAGES.notFound,
  },
  {
    test: /^MCP server must be active before|^Only active MCP servers/,
    status: 409,
    code: 'CONFLICT',
    message: () =>
      'This tool server is turned off. Turn it back on, then try again.',
  },
  {
    test: /^Only disabled MCP servers can be reconnected/,
    status: 409,
    code: 'CONFLICT',
    message: () => `This tool server is already on. ${STALE}`,
  },
  {
    test: /^MCP server changed before/,
    status: 409,
    code: 'CONFLICT',
    message: () => `This tool server changed while you were working. ${STALE}`,
  },
  {
    test: /matches the egress denylist/,
    status: 403,
    code: 'FORBIDDEN',
    message: () =>
      'This server address is blocked by your network rules. Choose another address.',
  },
  {
    test: /private, loopback|local or metadata hosts|resolve only to public/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () =>
      'This server address is on a private network. Use a public address.',
  },
  {
    test: /did not resolve to a public address/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () =>
      'Gantry could not find this server address. Check that it is spelled right and reachable from the internet.',
  },
  {
    test: /requires url|must use https|must not include credentials|Unsupported MCP server transport|^Invalid URL/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () =>
      'This server address is not valid. Use a full https:// address with no username or password in it.',
  },
  {
    test: /raw secret/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () =>
      'The server details contain a password or key. Remove it and use a saved login instead.',
  },
  {
    test: /^Invalid MCP tool pattern|^Auto-approved MCP tool must also/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () =>
      'One of the tool names is not valid. Use letters, numbers, dots, dashes or underscores, with an optional * at the end.',
  },
  {
    test: /^MCP server name is reserved/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () => 'This name is reserved. Choose another name.',
  },
  {
    test: /^MCP server name must start/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () =>
      'This name cannot be used. Start with a lowercase letter and use only lowercase letters, numbers, dashes or underscores.',
  },
  {
    test: /MCP credential ref|MCP credential target/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () =>
      'A login name is not valid. Use the name of a saved login, once each.',
  },
  {
    test: /networkHosts/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () =>
      'The network hosts are not valid. List only the hosts this server needs.',
  },
  {
    test: /^stdio_template MCP server|^npx-package MCP server/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () =>
      'This local tool server setup is not complete. Choose an approved template and a sandbox, and add logins as saved logins.',
  },
  {
    test: /^Choose one or more distinct agents/,
    status: 400,
    code: 'INVALID_REQUEST',
    message: () => MCP_ROUTE_MESSAGES.chooseEmployees,
  },
  {
    test: /^Agent not found/,
    status: 404,
    code: 'NOT_FOUND',
    message: () =>
      'That employee no longer exists. Reload the page and choose again.',
  },
  {
    test: /^Agent must be active before binding/,
    status: 409,
    code: 'CONFLICT',
    message: () =>
      'That employee is paused. Turn them back on, then attach the server.',
  },
  {
    test: /already have this source attached/,
    status: 409,
    code: 'CONFLICT',
    message: () =>
      'One or more of these employees already have this server. Reload the page to see who is attached.',
  },
  {
    test: /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|timed out/i,
    status: 502,
    code: 'UNAVAILABLE',
    message: () =>
      'Gantry could not reach this tool server. Check that it is running and its address is right, then try again.',
  },
];

/** Messages already written for people, passed through unchanged. */
const PLAIN_MESSAGES = new Set([
  'Turn this tool server back on before you change its tools.',
  'This tool server changed while you were saving. Reload the page and try again.',
]);

/**
 * Maps any error from a tool server route to plain words. Unknown errors get
 * one generic sentence; the caller logs their detail.
 */
export function browserMcpError(error: unknown): BrowserMcpError & {
  known: boolean;
} {
  if (error instanceof MissingCapabilitySecretError) {
    return {
      status: 400,
      code: 'INVALID_REQUEST',
      message:
        'This tool server needs a login that is not saved yet. Add the login, then try again.',
      known: true,
    };
  }
  const message = error instanceof Error ? error.message : '';
  if (error instanceof ApplicationError && PLAIN_MESSAGES.has(message)) {
    return {
      status: error.code === 'CONFLICT' ? 409 : 400,
      code: error.code,
      message,
      known: true,
    };
  }
  for (const rule of RULES) {
    const match = message.match(rule.test);
    if (match) {
      return {
        status: rule.status,
        code: rule.code,
        message: rule.message(match),
        known: true,
      };
    }
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: MCP_ROUTE_MESSAGES.unknown,
    known: false,
  };
}
