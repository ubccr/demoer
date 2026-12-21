/** Demoer's mark: a guide beside a screen with a cursor, as the page itself is laid out. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true" className={className}>
      <rect x="1.75" y="2.75" width="16.5" height="14.5" rx="3" />
      <path d="M9 2.75h6.25a3 3 0 0 1 3 3v8.5a3 3 0 0 1-3 3H9z" fill="currentColor" />
      <path d="M4.5 7h2M4.5 10h2" />
      <path d="M11.75 13.25h3" className="stroke-background" />
    </svg>
  );
}
