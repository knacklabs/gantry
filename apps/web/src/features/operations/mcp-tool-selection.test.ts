// Test audit: the rule that a listed tool becomes an exact allowed name and
// never a wildcard. New; closest none (the dialog and the server page both
// call this rule).
import { describe, expect, it } from 'vitest';

import {
  allowedToolPatternsFor,
  isSelectableToolName,
} from './mcp-tool-selection';

describe('choosing a tool server tools', () => {
  it.each(['records*', 'get sum', 'records/read', ''])(
    'never selects the listed name %j',
    (name) => {
      expect(isSelectableToolName(name)).toBe(false);
    },
  );

  it.each(['get-sum', 'records.read', 'list_records'])(
    'selects the listed name %j',
    (name) => {
      expect(isSelectableToolName(name)).toBe(true);
    },
  );

  it('sends exact checked names and adds typed names once each', () => {
    expect(
      allowedToolPatternsFor({
        checked: ['get-sum', 'echo'],
        typed: ' echo, read_*\nsearch ',
      }),
    ).toEqual(['get-sum', 'echo', 'read_*', 'search']);
  });

  it('never turns a checked name into a wildcard', () => {
    expect(
      allowedToolPatternsFor({ checked: ['records*', 'get-sum'], typed: '' }),
    ).toEqual(['get-sum']);
  });
});
