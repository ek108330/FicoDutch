import { useLayoutEffect, useRef } from "react";

export function useLobbyLayout() {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const layout = ref.current;
    const frame = layout?.parentElement;
    const page = frame?.parentElement;
    const log = layout?.querySelector<HTMLElement>(".chat-log");
    if (!layout || !frame || !page || !log) return;

    const viewport = window.visualViewport;
    let task = 0;

    const update = () => {
      task = 0;
      const height = viewport && viewport.scale === 1 ? viewport.height : window.innerHeight;
      if (height > 0) page.style.setProperty("--hub-viewport-height", `${height}px`);
      const frameStyle = getComputedStyle(frame);
      const available = frame.clientHeight - parseFloat(frameStyle.paddingTop) - parseFloat(frameStyle.paddingBottom);
      const lists = Array.from(layout.querySelectorAll<HTMLUListElement>(".admission-queue, .home-friends-list"), (element) => {
        const style = getComputedStyle(element);
        const row = parseFloat(style.gridAutoRows);
        const visible = element.getBoundingClientRect().height;
        const minimum = Math.min(row, element.scrollHeight);
        const preferred = Math.min(2.5 * row + 2 * parseFloat(style.rowGap), element.scrollHeight);
        return { element, visible, minimum, preferred };
      });
      const fixed = layout.getBoundingClientRect().height - log.getBoundingClientRect().height -
        lists.reduce((total, { visible }) => total + visible, 0);
      // The chat gets any spare height. Only shrink lists once the chat has reached three lines.
      const room = available - fixed - parseFloat(getComputedStyle(log).minHeight);
      const minimum = lists.reduce((total, list) => total + list.minimum, 0);
      const preferred = lists.reduce((total, list) => total + list.preferred, 0);
      const fraction = preferred > minimum ? Math.max(0, Math.min(1, (room - minimum) / (preferred - minimum))) : 1;
      for (const { element, minimum, preferred } of lists) {
        if (fraction === 1) element.style.removeProperty("--hub-list-limit");
        else element.style.setProperty("--hub-list-limit", `${Math.floor(minimum + fraction * (preferred - minimum))}px`);
      }

      const composer = document.activeElement?.closest(".chat-composer");
      if (composer && layout.contains(composer)) {
        const hidden = composer.getBoundingClientRect().bottom - frame.getBoundingClientRect().bottom;
        if (hidden > 0) frame.scrollTop += Math.ceil(hidden);
      }
    };

    function schedule() {
      if (!task) task = window.requestAnimationFrame(update);
    }

    const resize = new ResizeObserver(schedule);
    resize.observe(frame);
    resize.observe(layout);
    const content = new MutationObserver((changes) => {
      if (changes.some(({ target }) => !(target instanceof Element && target.closest(".chat-typing")))) schedule();
    });
    content.observe(layout, { childList: true, subtree: true });
    viewport?.addEventListener("resize", schedule);
    window.addEventListener("resize", schedule);
    update();
    return () => {
      resize.disconnect();
      content.disconnect();
      viewport?.removeEventListener("resize", schedule);
      window.removeEventListener("resize", schedule);
      window.cancelAnimationFrame(task);
      page.style.removeProperty("--hub-viewport-height");
    };
  }, []);

  return ref;
}
