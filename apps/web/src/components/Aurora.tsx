/**
 * Ambient background: two slowly drifting colour fields behind a fine grid.
 *
 * Purely decorative, so it is `aria-hidden` and `pointer-events-none`. It sits
 * in a fixed layer behind the content rather than as a body background, which
 * keeps it stationary while the page scrolls and stops the blur from being
 * recomputed on every scroll frame.
 *
 * The drift animations are long (26s and 32s) and deliberately not multiples of
 * each other, so the pair never settles into a visible loop. Both stop under
 * `prefers-reduced-motion` via the global rule in globals.css.
 */
export function Aurora({ intensity = 'normal' }: { intensity?: 'normal' | 'subtle' }) {
  const opacity = intensity === 'subtle' ? 'opacity-40' : 'opacity-70';

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      {/* Indigo field, upper left. */}
      <div
        className={`animate-drift-a absolute -left-[15%] -top-[20%] size-[55vmax] rounded-full blur-3xl ${opacity}`}
        style={{
          background:
            'radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--color-brand) 34%, transparent), transparent 68%)',
        }}
      />
      {/* Violet field, lower right. */}
      <div
        className={`animate-drift-b absolute -bottom-[25%] -right-[10%] size-[50vmax] rounded-full blur-3xl ${opacity}`}
        style={{
          background:
            'radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--color-accent) 30%, transparent), transparent 68%)',
        }}
      />
      {/* Fine grid, faded out toward the edges so it never meets a hard border. */}
      <div
        className="absolute inset-0 opacity-[0.035] dark:opacity-[0.07]"
        style={{
          backgroundImage:
            'linear-gradient(var(--color-content) 1px, transparent 1px), linear-gradient(90deg, var(--color-content) 1px, transparent 1px)',
          backgroundSize: '56px 56px',
          maskImage: 'radial-gradient(ellipse 80% 60% at 50% 40%, black, transparent 100%)',
          WebkitMaskImage: 'radial-gradient(ellipse 80% 60% at 50% 40%, black, transparent 100%)',
        }}
      />
    </div>
  );
}
