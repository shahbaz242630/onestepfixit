// One-time scroll reveal for homepage timelines (service line map, "how a job works").
// The hidden state (.is-waiting) is only ever set here, by JS, so crawlers, no-JS
// visitors and reduced-motion users always see everything. Elements already on
// screen when the script runs are left alone (no flash of hidden content).
export function reveal(selector: string, threshold = 0.15): void {
  const els = document.querySelectorAll<HTMLElement>(selector);
  if (!els.length || !('IntersectionObserver' in window)) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.replace('is-waiting', 'is-in');
        io.unobserve(e.target);
      }
    },
    { threshold },
  );
  for (const el of els) {
    if (el.getBoundingClientRect().top < innerHeight * 0.85) continue;
    el.classList.add('is-waiting');
    io.observe(el);
  }
}
