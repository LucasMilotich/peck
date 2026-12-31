interface Props {
  label: string;
  value: string;
  onChange(value: string): void;
  onEnter?(): void;
}

export function Search({ label, value, onChange, onEnter }: Props) {
  return (
    <input
      type="search"
      className="search"
      aria-label={label}
      placeholder={label}
      value={value}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape") onChange("");
        else if (e.key === "Enter") {
          e.preventDefault(); // it can be inside a form
          onEnter?.();
        }
      }}
    />
  );
}

/** Every word has to appear, in any order. An empty search matches everything. */
export function matches(search: string, text: string): boolean {
  const target = text.toLowerCase();
  return search.toLowerCase().split(/\s+/).every((word) => target.includes(word));
}
