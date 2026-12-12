import { CircleAlert, Check, Copy } from 'lucide-react';
import { useState, type ComponentProps } from 'react';

import { Button } from './button';

type CopyButtonProps = Omit<
  ComponentProps<typeof Button>,
  'children' | 'onClick'
> & {
  label?: string;
  value: string;
};

export function CopyButton({
  label = 'Copy',
  value,
  ...props
}: CopyButtonProps) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('copied');
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof DOMException)) {
        throw error;
      }
      setStatus('failed');
    }
  }

  const copied = status === 'copied';
  const failed = status === 'failed';
  return (
    <>
      <Button {...props} onClick={() => void copy()} type="button">
        {copied ? (
          <Check aria-hidden="true" />
        ) : failed ? (
          <CircleAlert aria-hidden="true" />
        ) : (
          <Copy aria-hidden="true" />
        )}
        {copied ? 'Copied' : failed ? 'Copy failed' : label}
      </Button>
      <span className="sr-only" role="status">
        {status === 'failed'
          ? 'Copy failed. Check your browser’s clipboard permissions and try again.'
          : copied
            ? 'Copied.'
            : ''}
      </span>
    </>
  );
}
