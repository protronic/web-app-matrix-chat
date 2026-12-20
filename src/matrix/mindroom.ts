/** MindRoom room setting which prevents answers without an explicit mention. */
export const roomSettingsEventType = 'io.mindroom.room_settings';
export const replyModeStateKey = 'reply_mode';

/** Supported reply modes and their exact state-event content. */
export const replyModeContents = {
  mentions: {value: 'mentions'},
} as const;

export type ReplyMode = keyof typeof replyModeContents;

/** Current setting and the power level needed to replace it. */
export type ReplyModeSnapshot = {
  /** False when the state event is absent; content is undefined then. */
  exists: boolean;
  content: unknown;
  /** Level from `events[type]`, falling back to `state_default`. */
  required: number;
};
