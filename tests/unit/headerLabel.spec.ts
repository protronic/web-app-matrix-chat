import {describe, expect, it} from 'vitest';
import {formatHeaderCount} from '../../src/ui/headerLabel';

describe('formatHeaderCount', () => {
  it.each([
    [0, '0'],
    [1, '1'],
    [99, '99'],
    [100, '99+'],
    [1200, '99+'],
  ])('formats %i as %s', (total, expected) => {
    expect(formatHeaderCount(total)).toBe(expected);
  });
});
