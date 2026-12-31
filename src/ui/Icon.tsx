/** Drawn with lines on a square of 16, all with the same weight. */
const PATHS = {
  sparkle: "M7 2.5 8.3 6.2 12 7.5 8.3 8.8 7 12.5 5.7 8.8 2 7.5 5.7 6.2ZM12.5 10.5v3M11 12h3",
  terminal: "M2.5 3h11v10h-11ZM5 6l2 2-2 2M8.5 10.5h2.5",
  pencil: "M3 13l.6-2.7 7.2-7.2 2.1 2.1-7.2 7.2ZM9.5 4.4l2.1 2.1",
  close: "M4 4l8 8M12 4l-8 8",
  plus: "M8 3v10M3 8h10",
  down: "M4 6l4 4 4-4",
  right: "M6 4l4 4-4 4",
  minimize: "M8 4 4 8l4 4M12.5 4l-4 4 4 4",
  expand: "M3.5 4l4 4-4 4M8 4l4 4-4 4",
  dockBottom: "M2.5 3h11v10h-11ZM2.5 9.5h11",
  dockRight: "M2.5 3h11v10h-11ZM9.5 3v10",
  check: "M3.5 8.5l3 3 6-7",
  comment: "M2.5 3h11v8h-6l-3 2.5V11h-2Z",
};

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width={16} height={16} aria-hidden>
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
