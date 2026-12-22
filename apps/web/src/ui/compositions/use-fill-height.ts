import { useLayoutEffect, type RefObject } from 'react';

/**
 * Sizes `region` to fill the screen below its top edge, leaving room for the
 * optional `footer` and the page's bottom padding. Without a footer its height
 * counts as 0.
 */
export function useFillHeight(
  region: RefObject<HTMLElement | null>,
  footer?: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    const body = region.current!;
    const controls = footer?.current;
    const main = body.closest('main');
    function measure() {
      // Use the document position so scrolling the page cannot grow the table.
      const top = body.getBoundingClientRect().top + window.scrollY;
      const bottom = main
        ? parseFloat(getComputedStyle(main).paddingBottom)
        : 0;
      body.style.height =
        'calc(100dvh - ' +
        (top + (controls?.offsetHeight ?? 0) + bottom + 1) +
        'px)';
    }
    measure();
    // Write after resize delivery, since the new height also resizes the panel.
    let frame = 0;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    if (controls) resize.observe(controls);
    // Wrapping filters and inline notices can move the table without a window resize.
    for (
      let parent = body.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      resize.observe(parent);
      if (parent === main || parent.getAttribute('role') === 'dialog') break;
    }
    window.addEventListener('resize', measure);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', measure);
    };
  }, [region, footer]);
}
