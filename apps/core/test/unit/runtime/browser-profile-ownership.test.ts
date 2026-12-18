import { expect, it } from 'vitest';
import { isBrowserProfileOwnedByAgent } from '@core/runtime/browser-profile-ownership.js';
import { resolveConversationBrowserProfile } from '@core/shared/browser-profile-scope.js';

// Audit: pure ownership rule; prefix matching could erase a different employee.
// Closest shared/browser-profile-scope.test.ts proves naming, not ownership.
// New table-driven owner, with no production seam.
it("matches a deleted employee's saved logins by recorded owner, history or unambiguous name only", () => {
  const name = (folder: string) =>
    resolveConversationBrowserProfile({
      agentId: folder,
      workspaceKey: folder,
      conversationId: 'sl:earlier',
      providerAccountId: null,
    });
  const longFolder = 'sales'.repeat(12);
  const cases = [
    { profileName: name('sales'), agentFolder: 'sales', expected: true },
    {
      profileName: name('sales-support'),
      agentFolder: 'sales',
      expected: false,
    },
    {
      profileName: name('sales'),
      agentFolder: 'sales-support',
      expected: false,
    },
    {
      profileName: name('Sales'),
      agentFolder: 'Sales',
      currentAgentFolders: ['sales'],
      expected: false,
    },
    {
      profileName: name('Sales'),
      agentFolder: 'Sales',
      recordedAgentFolder: 'Sales',
      currentAgentFolders: ['sales'],
      expected: true,
    },
    {
      profileName: name('Sales'),
      agentFolder: 'Sales',
      recordedAgentFolder: 'sales',
      expected: false,
    },
    { profileName: name(longFolder), agentFolder: longFolder, expected: false },
    {
      profileName: name(longFolder),
      agentFolder: longFolder,
      historyProfileNames: [name(longFolder)],
      expected: true,
    },
    {
      profileName: name(longFolder),
      agentFolder: longFolder,
      recordedAgentFolder: longFolder,
      expected: true,
    },
    {
      profileName: name('x'.repeat(46)),
      agentFolder: 'x'.repeat(46),
      expected: true,
    },
    {
      profileName: name('x'.repeat(47)),
      agentFolder: 'x'.repeat(47),
      expected: false,
    },
    {
      profileName: 'gantry',
      agentFolder: 'sales',
      recordedAgentFolder: 'sales',
      historyProfileNames: ['gantry'],
      expected: false,
    },
    { profileName: 'c-sales-invalid', agentFolder: 'sales', expected: false },
  ];
  for (const { expected, ...input } of cases) {
    expect(
      isBrowserProfileOwnedByAgent({
        currentAgentFolders: ['sales', 'sales-support'],
        ...input,
      }),
      JSON.stringify(input),
    ).toBe(expected);
  }
});
