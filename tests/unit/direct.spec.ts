import {describe, expect, it} from 'vitest';
import {directUserId, findDirectRoom, localpart} from '../../src/matrix/direct';

const own = '@alice:matrix.test.oc';

describe('directUserId', () => {
  it('maps simple names and lowercases like Tuwunel', () => {
    expect(directUserId('dennis', own)).toBe('@dennis:matrix.test.oc');
    expect(directUserId('Dennis', own)).toBe('@dennis:matrix.test.oc');
    expect(directUserId('DENNIS', own)).toBe('@dennis:matrix.test.oc');
  });

  it('keeps every punctuation character allowed in a Matrix localpart', () => {
    expect(directUserId('Dennis.A=_-/+', own)).toBe('@dennis.a=_-/+:matrix.test.oc');
  });

  it('does not replace or trim invalid characters', () => {
    for (const username of [
      'dennis smith',
      ' dennis',
      'dennis ',
      'dennis@example.org',
      '@dennis:matrix.test.oc',
      'dennis:other',
      'dennis!',
      '',
    ]) {
      expect(directUserId(username, own), username).toBeNull();
    }
  });

  it('rejects non-ASCII names after lowercasing, including umlauts', () => {
    expect(directUserId('Jürgen', own)).toBeNull();
    expect(directUserId('ÅSA', own)).toBeNull();
  });

  it('limits the complete address to 255 bytes', () => {
    const server = 'matrix.test.oc';
    const longest = 255 - `@:${server}`.length;
    expect(directUserId('a'.repeat(longest), `@alice:${server}`)).toBe(
      `@${'a'.repeat(longest)}:${server}`,
    );
    expect(directUserId('a'.repeat(longest + 1), `@alice:${server}`)).toBeNull();
  });

  it('needs a valid own address with a server name', () => {
    expect(directUserId('dennis', '@alice')).toBeNull();
    expect(directUserId('dennis', '@alice:')).toBeNull();
    expect(directUserId('dennis', 'alice:matrix.test.oc')).toBeNull();
    expect(directUserId('dennis', '@:matrix.test.oc')).toBeNull();
  });

  it('keeps the complete server name, including a port', () => {
    expect(directUserId('Dennis', '@alice:matrix.test.oc:8448')).toBe(
      '@dennis:matrix.test.oc:8448',
    );
  });
});

describe('localpart', () => {
  it('returns the localpart without @ or server name', () => {
    expect(localpart('@dennis:matrix.test.oc')).toBe('dennis');
    expect(localpart('@dennis:matrix.test.oc:8448')).toBe('dennis');
    expect(localpart('dennis')).toBe('dennis');
    expect(localpart('@:matrix.test.oc')).toBe('');
  });
});

describe('findDirectRoom', () => {
  const membership = (rooms: Record<string, {own: string | null; peer: string | null}>) => {
    return (roomId: string) => rooms[roomId] ?? {own: null, peer: null};
  };

  it('accepts a joined peer and an invited peer, but not a left or unknown peer', () => {
    const direct = {'@bob:matrix.test.oc': ['!joined:x', '!invited:x', '!left:x', '!unknown:x']};
    const rooms = {
      '!joined:x': {own: 'join', peer: 'join'},
      '!invited:x': {own: 'join', peer: 'invite'},
      '!left:x': {own: 'join', peer: 'leave'},
    };
    expect(findDirectRoom(direct, '@bob:matrix.test.oc', membership(rooms))).toBe('!joined:x');
    expect(
      findDirectRoom(
        {'@bob:matrix.test.oc': ['!left:x', '!unknown:x', '!invited:x']},
        '@bob:matrix.test.oc',
        membership(rooms),
      ),
    ).toBe('!invited:x');
  });

  it('does not reuse a room the signed-in user has left', () => {
    const direct = {'@bob:matrix.test.oc': ['!left:x']};
    expect(
      findDirectRoom(
        direct,
        '@bob:matrix.test.oc',
        membership({'!left:x': {own: 'leave', peer: 'join'}}),
      ),
    ).toBeNull();
  });

  it('returns null without an entry or a usable room', () => {
    expect(findDirectRoom({}, '@bob:matrix.test.oc', membership({}))).toBeNull();
    expect(
      findDirectRoom(
        {'@bob:matrix.test.oc': []},
        '@bob:matrix.test.oc',
        membership({}),
      ),
    ).toBeNull();
  });

  it('chooses the first matching entry stably', () => {
    const direct = {'@bob:matrix.test.oc': ['!first:x', '!second:x']};
    const rooms = {
      '!first:x': {own: 'join', peer: 'invite'},
      '!second:x': {own: 'join', peer: 'join'},
    };
    const find = () => findDirectRoom(direct, '@bob:matrix.test.oc', membership(rooms));
    expect(find()).toBe('!first:x');
    expect(find()).toBe('!first:x');
  });
});
