import { useRef, type PointerEvent } from "react";

const MIN = 150;
const MAX = 700;
const STEP = 10;
const clamp = (width: number) => Math.round(Math.min(MAX, Math.max(MIN, width)));

interface Props {
  label: string;
  /** Which edge of the panel it is on. At the top, the width is a height. */
  edge?: "right" | "left" | "top";
  width: number;
  initial: number;
  onResize(width: number): void;
  /** The user let go: time to save it. */
  onDone(width: number): void;
}

/** Handle on the edge of a panel. Drag it, use the arrow keys, or double click to reset. */
export function Resizer({ label, edge = "right", width, initial, onResize, onDone }: Props) {
  const drag = useRef<{ at: number; width: number } | null>(null);
  const grows = edge === "right" ? 1 : -1;
  const position = (e: PointerEvent) => (edge === "top" ? e.clientY : e.clientX);
  const moved = (e: PointerEvent) => clamp(drag.current!.width + grows * (position(e) - drag.current!.at));
  const [less, more] = edge === "top" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
  const set = (next: number) => {
    onResize(clamp(next));
    onDone(clamp(next));
  };
  return (
    <div
      className="resizer"
      role="separator"
      data-edge={edge}
      aria-orientation={edge === "top" ? "horizontal" : "vertical"}
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      tabIndex={0}
      title="Drag to change the size. Double click resets it."
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { at: position(e), width };
      }}
      onPointerMove={(e) => drag.current && onResize(moved(e))}
      onPointerUp={(e) => {
        if (!drag.current) return;
        const next = moved(e);
        drag.current = null;
        onDone(next);
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onDoubleClick={() => set(initial)}
      onKeyDown={(e) => {
        if (e.key === less) set(width - grows * STEP);
        else if (e.key === more) set(width + grows * STEP);
      }}
    />
  );
}
