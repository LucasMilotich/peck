import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { Prefs } from "../core/config";
import type { ReviewState } from "../server/api";
import { FileDiff } from "./FileDiff";

export interface DiffListHandle {
  jumpTo(path: string): void;
}

interface Props {
  ref: Ref<DiffListHandle>;
  wt: string;
  state: ReviewState;
  view: Prefs["view"];
  onActive(path: string): void;
}

/**
 * Every changed file in one scroll. Files load as they come near the screen and change height,
 * so the list remembers which file is at the top and keeps it in place.
 */
export function DiffList({ ref, wt, state, view, onActive }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ path: string; offset: number } | null>(null);
  /** After a jump, the chosen file stays the anchor until the user scrolls. */
  const jumping = useRef(false);
  const [near, setNear] = useState<ReadonlySet<string>>(new Set());
  const observer = useRef<IntersectionObserver | null>(null);
  const pending = useRef(new Set<Element>());

  const sectionOf = (path: string) =>
    [...content.current!.children].find((el) => (el as HTMLElement).dataset.path === path) as HTMLElement | undefined;
  const offsetOf = (el: Element) => el.getBoundingClientRect().top - scroller.current!.getBoundingClientRect().top;

  const recordAnchor = useCallback(() => {
    if (jumping.current || !content.current) return;
    const top = [...content.current.children].find((el) => el.getBoundingClientRect().bottom - scroller.current!.getBoundingClientRect().top > 1);
    if (!top) return;
    const path = (top as HTMLElement).dataset.path!;
    anchor.current = { path, offset: offsetOf(top) };
    onActive(path);
  }, [onActive]);

  const jumpTo = useCallback((path: string) => {
    const section = sectionOf(path);
    if (!section) return;
    jumping.current = true;
    anchor.current = { path, offset: 0 };
    scroller.current!.scrollTop += offsetOf(section);
    onActive(path);
  }, [onActive]);
  useImperativeHandle(ref, () => ({ jumpTo }), [jumpTo]);

  useEffect(() => {
    recordAnchor();
    const resize = new ResizeObserver(() => {
      const section = anchor.current && sectionOf(anchor.current.path);
      if (section) scroller.current!.scrollTop += offsetOf(section) - anchor.current!.offset;
      else recordAnchor();
    });
    resize.observe(content.current!);
    const intersection = new IntersectionObserver(
      (entries) => {
        const paths = entries.filter((e) => e.isIntersecting).map((e) => (e.target as HTMLElement).dataset.path!);
        if (paths.length) setNear((old) => (paths.every((p) => old.has(p)) ? old : new Set([...old, ...paths])));
      },
      { root: scroller.current, rootMargin: "400px 0px" },
    );
    observer.current = intersection;
    for (const el of pending.current) intersection.observe(el);
    return () => {
      resize.disconnect();
      intersection.disconnect();
    };
  }, [recordAnchor]);

  const track = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    pending.current.add(el);
    observer.current?.observe(el);
    return () => {
      pending.current.delete(el);
      observer.current?.unobserve(el);
    };
  }, []);

  const userScrolls = () => {
    jumping.current = false;
  };

  return (
    <div
      className="diff-list"
      ref={scroller}
      tabIndex={-1}
      onScroll={recordAnchor}
      onWheel={userScrolls}
      onTouchStart={userScrolls}
      onPointerDown={userScrolls}
      onKeyDown={userScrolls}
    >
      <div ref={content}>
        {state.files.map((f) => (
          <FileDiff
            key={f.path}
            ref={track}
            wt={wt}
            file={f}
            filesVersion={state.filesVersion}
            view={view}
            near={near.has(f.path)}
            onCollapse={() => {
              const section = sectionOf(f.path);
              if (section && offsetOf(section) < 0) jumpTo(f.path);
            }}
          />
        ))}
      </div>
    </div>
  );
}
