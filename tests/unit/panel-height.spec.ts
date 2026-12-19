import {describe, expect, it} from 'vitest';
import {availablePanelHeight, type PanelHeightMetrics} from '../../src/ui/panelHeight';

const metrics: PanelHeightMetrics = {
  containerTop: 100,
  containerClientTop: 2,
  containerClientHeight: 786,
  containerScrollTop: 0,
  containerPaddingTop: 8,
  containerPaddingBottom: 10,
  // Twenty pixels of host content are above the panel.
  panelTop: 130,
};

describe('availablePanelHeight', () => {
  it('subtracts borders, padding and host content above the panel', () => {
    // Inner bottom is 888; the panel ends at 878, leaving ten pixels of padding.
    expect(availablePanelHeight(metrics)).toBe(748);
    expect(metrics.panelTop + 748).toBe(878);
  });

  it('gives the same height while the container is scrolled', () => {
    expect(
      availablePanelHeight({...metrics, containerScrollTop: 45, panelTop: metrics.panelTop - 45}),
    ).toBe(748);
  });

  it('handles a panel at the content start without host content above it', () => {
    expect(
      availablePanelHeight({
        ...metrics,
        containerClientTop: 0,
        containerPaddingTop: 8,
        containerPaddingBottom: 12,
        panelTop: 108,
      }),
    ).toBe(766);
  });

  it('rounds fractional results down to avoid an overflow pixel', () => {
    expect(availablePanelHeight({...metrics, containerPaddingBottom: 10.75})).toBe(747);
  });

  it('never returns a negative height', () => {
    expect(availablePanelHeight({...metrics, panelTop: 1000})).toBe(0);
  });

  it.each([
    ['a hidden container', {...metrics, containerClientHeight: 0}],
    ['a non-finite rectangle', {...metrics, panelTop: Number.NaN}],
    ['a non-finite padding', {...metrics, containerPaddingTop: Number.POSITIVE_INFINITY}],
  ])('returns the CSS fallback for %s', (_label, value) => {
    expect(availablePanelHeight(value)).toBeNull();
  });
});
