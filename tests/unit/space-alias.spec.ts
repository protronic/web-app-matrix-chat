import {describe, expect, it} from 'vitest';
import {spaceRoomAlias, spaceRoomAliasName, spaceUuid} from '../../src/space/alias';

const own = '@alice:matrix.test.oc';

describe('spaceUuid', () => {
  it('extracts and lowercases the part after the dollar sign', () => {
    expect(spaceUuid('storage$550E8400-E29B-41D4-A716-446655440000')).toBe(
      '550e8400-e29b-41d4-a716-446655440000',
    );
    expect(spaceUuid('storage$ABCdef123')).toBe('abcdef123');
  });

  it('removes an opaque item id after the space UUID', () => {
    expect(spaceUuid('storage$ABC-123!opaque-item!another')).toBe('abc-123');
    expect(spaceUuid('storage$ABC-123!')).toBe('abc-123');
  });

  it('rejects missing, empty and invalid UUID parts', () => {
    for (const spaceId of [
      'storage',
      'storage$',
      'storage$!opaque',
      'storage$abc_def',
      'storage$abc$def',
      'storage$abc/def',
      'storage$abc:def',
      'storage$abc def',
      'storage$äbc',
      'storage$K',
      'storage!opaque$abc',
      '!',
      '',
    ]) {
      expect(spaceUuid(spaceId), spaceId).toBeNull();
    }
  });
});

describe('space room aliases', () => {
  it('builds the alias name for createRoom', () => {
    expect(spaceRoomAliasName('storage$ABC-123!item')).toBe('oc-space-abc-123');
    expect(spaceRoomAliasName('invalid')).toBeNull();
  });

  it('uses the complete server name from the own Matrix address', () => {
    expect(spaceRoomAlias('storage$ABC-123', own)).toBe(
      '#oc-space-abc-123:matrix.test.oc',
    );
    expect(spaceRoomAlias('storage$ABC-123', '@alice:matrix.test.oc:8448')).toBe(
      '#oc-space-abc-123:matrix.test.oc:8448',
    );
  });

  it('rejects an invalid space id or own Matrix address', () => {
    expect(spaceRoomAlias('invalid', own)).toBeNull();
    for (const userId of ['@alice', '@alice:', 'alice:matrix.test.oc', '@:matrix.test.oc']) {
      expect(spaceRoomAlias('storage$abc', userId), userId).toBeNull();
    }
  });
});
