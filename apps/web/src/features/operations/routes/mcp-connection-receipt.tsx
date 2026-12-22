import { useEffect, useRef } from 'react';

export function McpConnectionReceipt({ message }: { message: string }) {
  const receipt = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => receipt.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, []);

  return (
    <div className="rounded-lg border border-border bg-status-success-soft p-4">
      <p
        className="m-0 text-sm text-text"
        ref={receipt}
        role="status"
        tabIndex={-1}
      >
        {message}
      </p>
    </div>
  );
}
