/** The magnifier of Look for me, beside its name in the header and on the panel. */
export function SearchMark({ className = 'agent-search-mark' }: { readonly className?: string }) {
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3">
      <circle cx="5" cy="5" r="3.2" />
      <path d="M7.4 7.4L10.5 10.5" strokeLinecap="round" />
    </svg>
  );
}
