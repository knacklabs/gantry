const SELECTABLE_TOOL_NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * True when a listed tool name can be allowed exactly. A `*` would turn the
 * name into a wildcard, so such names are never selectable.
 */
export function isSelectableToolName(name: string): boolean {
  return SELECTABLE_TOOL_NAME.test(name);
}

/** The checked exact names plus the typed names, trimmed, without duplicates. */
export function allowedToolPatternsFor({
  checked,
  typed,
}: {
  checked: readonly string[];
  typed: string;
}): string[] {
  return [
    ...new Set([
      ...checked.filter(isSelectableToolName),
      ...typed
        .split(/[\s,]+/)
        .map((name) => name.trim())
        .filter(Boolean),
    ]),
  ];
}
