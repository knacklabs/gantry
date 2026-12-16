import { useEffect, useRef } from 'react';

export function useLoadOnScroll(
  canScroll: boolean,
  loadMore: () => void,
  rootMargin = '0px',
) {
  const box = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!canScroll || !end.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) loadMore();
      },
      { root: box.current, rootMargin },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [canScroll, loadMore, rootMargin]);
  return { box, end };
}
