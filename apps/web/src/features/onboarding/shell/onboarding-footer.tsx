import { ChevronRight, LoaderCircle } from 'lucide-react';
import { Button } from '../../../ui/primitives/button';

export function OnboardingFooter({
  disabled,
  backDisabled,
  onBack,
  onNext,
  pending,
}: {
  disabled: boolean;
  backDisabled: boolean;
  onBack: () => void;
  onNext: () => void;
  pending: boolean;
}) {
  return (
    <footer className="mx-auto mt-2 flex w-full max-w-[560px] items-center justify-between gap-3.5 border-t border-border pt-4.5">
      <Button
        type="button"
        variant="outline"
        className="h-10 rounded-[9px] border-border-strong bg-surface px-4.5 text-[13px] text-text-secondary"
        disabled={backDisabled || pending}
        onClick={onBack}
      >
        Back
      </Button>
      <Button
        type="button"
        className="h-10 gap-2 rounded-[9px] bg-ink px-4.5 text-[13px] text-ink-on hover:bg-ink-hover"
        disabled={disabled || pending}
        onClick={onNext}
      >
        {pending ? (
          <>
            <LoaderCircle
              aria-hidden
              className="size-3.75 motion-safe:animate-spin"
            />
            Saving…
          </>
        ) : (
          <>
            Continue <ChevronRight aria-hidden className="size-3.75" />
          </>
        )}
      </Button>
    </footer>
  );
}
