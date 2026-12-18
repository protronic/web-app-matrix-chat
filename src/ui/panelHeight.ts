export type PanelHeightMetrics = {
  /** Border-box top of the scrolling container. */
  containerTop: number;
  /** Top border width of the scrolling container. */
  containerClientTop: number;
  /** Visible height inside the border, including padding but excluding scrollbars. */
  containerClientHeight: number;
  /** Current scroll position, so measuring does not depend on it. */
  containerScrollTop: number;
  containerPaddingTop: number;
  containerPaddingBottom: number;
  /** Border-box top of the panel whose height is being calculated. */
  panelTop: number;
};

/**
 * Height which lets a panel fill the visible content area of its scrolling
 * ancestor without making that ancestor overflow. The panel offset includes
 * any content above it; scrollTop cancels the corresponding rectangle shift.
 * Fractions are rounded down so a fractional layout cannot add one overflow pixel.
 */
export function availablePanelHeight(metrics: PanelHeightMetrics): number | null {
  if (
    Object.values(metrics).some((value) => !Number.isFinite(value)) ||
    metrics.containerClientHeight <= 0
  ) {
    return null;
  }
  const panelOffset =
    metrics.panelTop -
    metrics.containerTop -
    metrics.containerClientTop +
    metrics.containerScrollTop -
    metrics.containerPaddingTop;
  const available =
    metrics.containerClientHeight -
    metrics.containerPaddingTop -
    metrics.containerPaddingBottom -
    panelOffset;
  return Math.max(0, Math.floor(available));
}
