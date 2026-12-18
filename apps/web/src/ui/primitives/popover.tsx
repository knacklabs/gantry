import { Popover as RadixPopover } from 'radix-ui';
import type { ComponentProps } from 'react';

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;

export function PopoverContent(
  props: ComponentProps<typeof RadixPopover.Content>,
) {
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content sideOffset={6} collisionPadding={8} {...props} />
    </RadixPopover.Portal>
  );
}
