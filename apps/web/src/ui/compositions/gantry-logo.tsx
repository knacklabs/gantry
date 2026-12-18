const logoUrl = `${import.meta.env.BASE_URL}brand/gantry-logo.svg?v=23-4`;
const markUrl = `${import.meta.env.BASE_URL}brand/gantry-mark.svg?v=23-4`;

export function GantryLogo({ className }: { className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 bg-current ${className}`}
      style={{
        maskImage: `url(${logoUrl})`,
        maskPosition: 'center',
        maskRepeat: 'no-repeat',
        maskSize: 'contain',
        WebkitMaskImage: `url(${logoUrl})`,
        WebkitMaskPosition: 'center',
        WebkitMaskRepeat: 'no-repeat',
        WebkitMaskSize: 'contain',
      }}
    />
  );
}

export function GantryMark({ className }: { className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 bg-current ${className}`}
      style={{
        maskImage: `url(${markUrl})`,
        maskPosition: 'center',
        maskRepeat: 'no-repeat',
        maskSize: 'contain',
        WebkitMaskImage: `url(${markUrl})`,
        WebkitMaskPosition: 'center',
        WebkitMaskRepeat: 'no-repeat',
        WebkitMaskSize: 'contain',
      }}
    />
  );
}

/* forge-ui-ignore spacing-scale: The approved hero mark has a 3px gap between its 13px cells. */
const gridSizes = { hero: 'gap-[3px] [&>i]:size-[13px]' };

export function GantryGridMark({ size }: { size: keyof typeof gridSizes }) {
  return (
    <span
      aria-hidden="true"
      className={`grid grid-cols-3 [&>i]:rounded-[2px] ${gridSizes[size]}`}
    >
      {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((cell) => (
        <i
          key={cell}
          className={
            cell === 9
              ? 'bg-(--hello-accent)'
              : [3, 5, 7].includes(cell)
                ? 'bg-(--ink)'
                : 'bg-(--surface-strong)'
          }
        />
      ))}
    </span>
  );
}
