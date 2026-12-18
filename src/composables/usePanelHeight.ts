import {nextTick, onBeforeUnmount, onMounted, ref, type Ref} from 'vue';
import {availablePanelHeight} from '../ui/panelHeight';

function scrollingAncestor(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflowY = getComputedStyle(parent).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return parent;
    }
  }
  return null;
}

function pixels(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Measures the height available to a sidebar panel from its nearest scrolling
 * ancestor. Null keeps the component's CSS fallback (height: 100%) in hosts
 * without such an ancestor. Only the panel's own inline style consumes the value.
 */
export function usePanelHeight(panel: Ref<HTMLElement | null>) {
  const height = ref<number | null>(null);
  let container: HTMLElement | null = null;
  let observer: ResizeObserver | undefined;
  let frame: number | undefined;

  function updateContainer() {
    const next = panel.value ? scrollingAncestor(panel.value) : null;
    if (next === container) return;
    observer?.disconnect();
    container = next;
    if (container && observer) observer.observe(container);
  }

  function measure() {
    frame = undefined;
    updateContainer();
    const element = panel.value;
    if (!element || !container) {
      height.value = null;
      return;
    }
    const style = getComputedStyle(container);
    const available = availablePanelHeight({
      containerTop: container.getBoundingClientRect().top,
      containerClientTop: container.clientTop,
      containerClientHeight: container.clientHeight,
      containerScrollTop: container.scrollTop,
      containerPaddingTop: pixels(style.paddingTop),
      containerPaddingBottom: pixels(style.paddingBottom),
      panelTop: element.getBoundingClientRect().top,
    });
    if (height.value !== available) height.value = available;
  }

  function scheduleMeasure() {
    if (frame !== undefined) return;
    if (typeof requestAnimationFrame === 'function') {
      frame = requestAnimationFrame(measure);
    } else {
      measure();
    }
  }

  onMounted(() => {
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(scheduleMeasure);
    }
    updateContainer();
    measure();
    window.addEventListener('resize', scheduleMeasure);
    // Fonts and host components can finish their first layout after mounting.
    void nextTick(scheduleMeasure);
  });

  onBeforeUnmount(() => {
    observer?.disconnect();
    window.removeEventListener('resize', scheduleMeasure);
    if (frame !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(frame);
    }
  });

  return height;
}
