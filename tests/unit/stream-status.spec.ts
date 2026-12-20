import {describe, expect, it} from 'vitest';
import type {MessageStream, StreamStatus} from '../../src/matrix/types';
import {
  isResponding,
  STREAM_STALE_MS,
  streamHint,
} from '../../src/ui/streamStatus';

const now = 1_800_000_000_000;
const stream = (status: StreamStatus, updatedAt = now): MessageStream => ({status, updatedAt});

describe('streamHint', () => {
  it('has no hint without a stream or for a completed answer', () => {
    expect(streamHint(undefined, now)).toBeNull();
    expect(streamHint(stream('completed'), now)).toBeNull();
    expect(isResponding(undefined, now)).toBe(false);
    expect(isResponding(stream('completed'), now)).toBe(false);
  });

  it('marks pending and streaming answers as responding while they are fresh', () => {
    for (const status of ['pending', 'streaming'] as const) {
      expect(streamHint(stream(status, now - STREAM_STALE_MS + 1), now)).toBe('responding');
      expect(isResponding(stream(status, now - STREAM_STALE_MS + 1), now)).toBe(true);
      expect(streamHint(stream(status, now - STREAM_STALE_MS), now)).toBeNull();
      expect(isResponding(stream(status, now - STREAM_STALE_MS), now)).toBe(false);
      expect(streamHint(stream(status, now - STREAM_STALE_MS - 1), now)).toBeNull();
    }
    expect(STREAM_STALE_MS).toBe(5 * 60 * 1000);
  });

  it('treats a small clock difference in the future as fresh', () => {
    expect(streamHint(stream('streaming', now + 1000), now)).toBe('responding');
    expect(isResponding(stream('pending', now + 1000), now)).toBe(true);
  });

  it('keeps approval, cancellation and error hints without a stale timeout', () => {
    const old = now - 24 * 60 * 60 * 1000;
    expect(streamHint(stream('approval_pending', old), now)).toBe('awaiting-approval');
    expect(streamHint(stream('cancelled', old), now)).toBe('cancelled');
    expect(streamHint(stream('error', old), now)).toBe('error');
    expect(isResponding(stream('approval_pending', old), now)).toBe(false);
    expect(isResponding(stream('cancelled', old), now)).toBe(false);
    expect(isResponding(stream('error', old), now)).toBe(false);
  });
});
