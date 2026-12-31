import { useRef, type PointerEvent } from "react";

const MIN = 150;
const MAX = 700;
const STEP = 10;
const clamp = (width: number) => Math.round(Math.min(MAX, Math.max(MIN, width)));

interface Props {
  label: string;
  width: number;
  initial: number;
  onResize(width: number): void;
  /** The user let go: time to save it. */
  onDone(width: number): void;
}

/** Handle on the right edge of a panel. Drag it, use the arrow keys, or double click to reset. */
export function Resizer({ label, width, initial, onResize, onDone }: Props) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const moved = (e: PointerEvent) => clamp(drag.current!.width + e.clientX - drag.current!.x);
  const set = (next: number) => {
    onResize(clamp(next));
    onDone(clamp(next));
  };
  return (
    <div
      className="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      tabIndex={0}
      title="Arrastrá para cambiar el ancho. Doble clic lo restablece."
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width };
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
        if (e.key === "ArrowLeft") set(width - STEP);
        else if (e.key === "ArrowRight") set(width + STEP);
      }}
    />
  );
}
