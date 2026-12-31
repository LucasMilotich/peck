import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import type { Prefs } from "../core/prefs";
import type { LocatedComment } from "../core/reviews";
import type { ReviewState } from "../server/api";
import { FileDiff } from "./FileDiff";

export interface DiffListHandle {
  jumpTo(path: string): void;
  jumpToThread(path: string, commentId: string | null): void;
}

interface Props {
  ref: Ref<DiffListHandle>;
  wt: string;
  state: ReviewState;
  view: Prefs["view"];
  onActive(path: string): void;
}

const NONE: LocatedComment[] = [];
/** Space left above a thread when jumping to it, so that its code can be seen. */
const THREAD_MARGIN = 160;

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
  const [focus, setFocus] = useState<{ path: string; id: string | null } | null>(null);
  /** Thread that has to be brought into view once its file has loaded. */
  const target = useRef<string | null>(null);
  const [near, setNear] = useState<ReadonlySet<string>>(new Set());
  const observer = useRef<IntersectionObserver | null>(null);
  const pending = useRef(new Set<Element>());

  const sectionOf = (path: string) =>
    [...content.current!.children].find((el) => (el as HTMLElement).dataset.path === path) as HTMLElement | undefined;
  const offsetOf = (el: Element) => el.getBoundingClientRect().top - scroller.current!.getBoundingClientRect().top;

  const recordAnchor = useCallback(() => {
    if (jumping.current || !content.current || !scroller.current?.clientHeight) return;
    const top = [...content.current.children].find((el) => el.getBoundingClientRect().bottom - scroller.current!.getBoundingClientRect().top > 1);
    if (!top) return;
    const path = (top as HTMLElement).dataset.path!;
    anchor.current = { path, offset: offsetOf(top) };
    onActive(path);
  }, [onActive]);

  const jumpTo = useCallback((path: string) => {
    const section = sectionOf(path);
    if (!section) return;
    target.current = null;
    jumping.current = true;
    anchor.current = { path, offset: 0 };
    scroller.current!.scrollTop += offsetOf(section);
    onActive(path);
  }, [onActive]);
  const jumpToThread = useCallback((path: string, id: string | null) => {
    jumpTo(path);
    target.current = id;
    setFocus({ path, id });
  }, [jumpTo]);
  useImperativeHandle(ref, () => ({ jumpTo, jumpToThread }), [jumpTo, jumpToThread]);

  const showTarget = useCallback(() => {
    const thread = target.current && content.current!.querySelector(`[data-thread="${target.current}"]`);
    if (!thread) return false;
    target.current = null;
    scroller.current!.scrollTop += offsetOf(thread) - THREAD_MARGIN;
    anchor.current!.offset = offsetOf(sectionOf(anchor.current!.path)!);
    return true;
  }, []);
  useEffect(() => void showTarget(), [focus, showTarget]);

  useEffect(() => {
    recordAnchor();
    const resize = new ResizeObserver(() => {
      if (!scroller.current?.clientHeight || showTarget()) return; // hidden behind the overview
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
  }, [recordAnchor, showTarget]);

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
    target.current = null;
  };

  const placed = useMemo(() => Map.groupBy(state.comments.filter((c) => !c.outdated), (c) => c.path), [state.comments]);

  const viewed = useMemo(() => new Set(state.viewed), [state.viewed]);
  const changed = useMemo(() => new Set(state.changedSinceViewed), [state.changedSinceViewed]);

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
            near={near.has(f.path) || focus?.path === f.path}
            comments={placed.get(f.path) ?? NONE}
            viewed={viewed.has(f.path)}
            changedSinceViewed={changed.has(f.path)}
            focus={focus?.path === f.path ? focus : null}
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
