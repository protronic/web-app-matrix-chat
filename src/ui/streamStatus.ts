import type {MessageStream} from '../matrix/types';

export const STREAM_STALE_MS = 5 * 60 * 1000;

export type StreamHint = 'responding' | 'awaiting-approval' | 'cancelled' | 'error';

/**
 * Hint to show at the message, null for none (`completed`, no status, or a
 * running answer without an edit for five minutes).
 */
export function streamHint(stream: MessageStream | undefined, now: number): StreamHint | null {
  if (!stream) return null;
  switch (stream.status) {
    case 'pending':
    case 'streaming':
      // A small clock difference must not make a new answer look stale.
      return now - stream.updatedAt < STREAM_STALE_MS ? 'responding' : null;
    case 'approval_pending':
      return 'awaiting-approval';
    case 'cancelled':
      return 'cancelled';
    case 'error':
      return 'error';
    case 'completed':
      return null;
  }
}

/** The answer is still being written and can be cancelled. */
export function isResponding(stream: MessageStream | undefined, now: number): boolean {
  return streamHint(stream, now) === 'responding';
}
