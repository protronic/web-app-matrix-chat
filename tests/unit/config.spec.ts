import {describe, expect, it} from 'vitest';
import {parseChatConfig} from '../../src/config';

const homeserverUrl = 'https://matrix.example.org';
const claude = '@mindroom_claude:matrix.example.org';
const mistral = '@mindroom_mistral:matrix.example.org';

describe('parseChatConfig', () => {
  describe('valid configuration', () => {
    it('accepts an https address of the homeserver', () => {
      expect(parseChatConfig({homeserverUrl})).toEqual({ok: true, config: {homeserverUrl, notifications: true}});
    });

    it('accepts both addresses', () => {
      expect(
        parseChatConfig({homeserverUrl, elementWebUrl: 'https://element.example.org'}),
      ).toEqual({
        ok: true,
        config: {
          homeserverUrl,
          elementWebUrl: 'https://element.example.org',
          notifications: true,
        },
      });
    });

    it.each([
      ['https://matrix.example.org/', 'https://matrix.example.org'],
      ['https://matrix.example.org//', 'https://matrix.example.org'],
      ['  https://matrix.example.org  ', 'https://matrix.example.org'],
      ['HTTPS://Matrix.Example.org', 'https://matrix.example.org'],
      ['https://matrix.example.org:443', 'https://matrix.example.org'],
      ['https://matrix.example.org:8448/', 'https://matrix.example.org:8448'],
      ['https://example.org/matrix/', 'https://example.org/matrix'],
    ])('normalizes %j to %j', (given, expected) => {
      expect(parseChatConfig({homeserverUrl: given})).toEqual({
        ok: true,
        config: {homeserverUrl: expected, notifications: true},
      });
    });

    it.each([
      ['http://localhost:8008/', 'http://localhost:8008'],
      ['http://127.0.0.1:8008', 'http://127.0.0.1:8008'],
      ['http://[::1]:8008', 'http://[::1]:8008'],
    ])('accepts http for the own machine: %j', (given, expected) => {
      expect(parseChatConfig({homeserverUrl: given})).toEqual({
        ok: true,
        config: {homeserverUrl: expected, notifications: true},
      });
    });

    it('ignores unknown keys', () => {
      expect(parseChatConfig({homeserverUrl, other: 1})).toEqual({
        ok: true,
        config: {homeserverUrl, notifications: true},
      });
    });
  });

  describe('notifications', () => {
    it.each([
      ['false', false, false],
      ['the string false', 'false', false],
      ['an uppercase string', 'FALSE', false],
      ['a string with white space', ' False ', false],
      ['a missing value', undefined, true],
      ['true', true, true],
      ['the string true', 'true', true],
      ['zero', 0, true],
      ['the string zero', '0', true],
      ['no', 'no', true],
      ['null', null, true],
      ['an object', {}, true],
      ['a list', [], true],
    ])('parses %s', (_name, value, expected) => {
      const raw = value === undefined ? {homeserverUrl} : {homeserverUrl, notifications: value};
      expect(parseChatConfig(raw)).toEqual({
        ok: true,
        config: {homeserverUrl, notifications: expected},
      });
    });

    it('is also read when Element Web is configured', () => {
      expect(
        parseChatConfig({
          homeserverUrl,
          elementWebUrl: 'https://element.example.org',
          notifications: 'false',
        }),
      ).toEqual({
        ok: true,
        config: {
          homeserverUrl,
          elementWebUrl: 'https://element.example.org',
          notifications: false,
        },
      });
    });
  });

  describe('assistant configuration', () => {
    it('accepts both entries and only trims the OpenCloud username', () => {
      expect(
        parseChatConfig({
          homeserverUrl,
          assistantUser: '  KieXT  ',
          assistantMatrixIds: [claude, mistral],
        }),
      ).toEqual({
        ok: true,
        config: {
          homeserverUrl,
          notifications: true,
          assistantUser: 'KieXT',
          assistantMatrixIds: [claude, mistral],
        },
      });
    });

    it('keeps a valid username when the ID list is missing so its derived ID stays excluded', () => {
      expect(parseChatConfig({homeserverUrl, assistantUser: 'kiext'})).toEqual({
        ok: true,
        config: {homeserverUrl, notifications: true, assistantUser: 'kiext'},
      });
    });

    it('does not activate the feature for an ID list without a username', () => {
      expect(
        parseChatConfig({homeserverUrl, assistantMatrixIds: [claude, mistral]}),
      ).toEqual({
        ok: true,
        config: {
          homeserverUrl,
          notifications: true,
          assistantMatrixIds: [claude, mistral],
        },
      });
    });

    it.each([
      ['null', null],
      ['a number', 42],
      ['an object', {}],
      ['a list', ['kiext']],
      ['an empty string', ''],
      ['white space', '   '],
    ])('omits an invalid assistantUser: %s', (_name, assistantUser) => {
      const result = parseChatConfig({
        homeserverUrl,
        assistantUser,
        assistantMatrixIds: [claude],
      });
      expect(result).toEqual({
        ok: true,
        config: {
          homeserverUrl,
          notifications: true,
          assistantMatrixIds: [claude],
        },
      });
    });

    it.each([
      ['null', null],
      ['text', claude],
      ['an object', {id: claude}],
      ['an empty list', []],
      ['a blank ID', ['']],
      ['an ID without a sigil', ['mindroom_claude:matrix.example.org']],
      ['an ID without a server', ['@mindroom_claude']],
      ['an ID with an empty server', ['@mindroom_claude:']],
      ['an uppercase localpart', ['@Mindroom_claude:matrix.example.org']],
      ['white space', [` ${claude}`]],
      ['an invalid DNS server', ['@mindroom_claude:bad_domain']],
      ['an invalid port', ['@mindroom_claude:matrix.example.org:123456']],
      ['a non-text entry', [claude, 42]],
      ['one invalid entry', [claude, 'invalid', mistral]],
      ['an exact duplicate', [claude, claude]],
      ['a sparse list', new Array(1)],
      [
        'more than ten IDs',
        Array.from({length: 11}, (_, index) => `@mindroom_${index}:matrix.example.org`),
      ],
    ])('omits the complete ID list for %s', (_name, assistantMatrixIds) => {
      expect(
        parseChatConfig({homeserverUrl, assistantUser: 'kiext', assistantMatrixIds}),
      ).toEqual({
        ok: true,
        config: {homeserverUrl, notifications: true, assistantUser: 'kiext'},
      });
    });

    it('accepts ten IDs', () => {
      const ids = Array.from(
        {length: 10},
        (_, index) => `@mindroom_${index}:matrix.example.org`,
      );
      expect(
        parseChatConfig({homeserverUrl, assistantUser: 'kiext', assistantMatrixIds: ids}),
      ).toMatchObject({ok: true, config: {assistantMatrixIds: ids}});
    });

    it('treats Matrix IDs and server names as case-sensitive for duplicates', () => {
      const upperServer = '@mindroom_claude:MATRIX.EXAMPLE.ORG';
      expect(
        parseChatConfig({
          homeserverUrl,
          assistantUser: 'kiext',
          assistantMatrixIds: [claude, upperServer],
        }),
      ).toMatchObject({
        ok: true,
        config: {assistantMatrixIds: [claude, upperServer]},
      });
    });
  });

  describe('missing address of the homeserver', () => {
    it.each([
      ['an empty configuration', {}],
      ['no configuration', undefined],
      ['null as configuration', null],
      ['a configuration that is not an object', 'https://matrix.example.org'],
      ['null as address', {homeserverUrl: null}],
      ['an empty string', {homeserverUrl: ''}],
      ['only white space', {homeserverUrl: '   '}],
      ['only the address of Element Web', {elementWebUrl: 'https://element.example.org'}],
    ])('reports "missing" for %s', (_name, raw) => {
      expect(parseChatConfig(raw)).toEqual({ok: false, homeserverUrlProblem: 'missing'});
    });
  });

  describe('invalid address of the homeserver', () => {
    it.each([
      ['a number', 42],
      ['a boolean', true],
      ['an object', {url: homeserverUrl}],
      ['a list', [homeserverUrl]],
      ['a host without scheme', 'matrix.example.org'],
      ['a relative address', '/matrix'],
      ['an address without slashes', 'https:matrix.example.org'],
      ['an address without host', 'https://'],
      ['http for another host', 'http://matrix.example.org'],
      ['http for a host that only starts with localhost', 'http://localhost.example.org'],
      ['another scheme', 'ftp://matrix.example.org'],
      ['a script address', 'javascript:alert(1)'],
      ['user name and password', 'https://user:secret@matrix.example.org'],
      ['a user name', 'https://user@matrix.example.org'],
      ['an empty user name', 'https://@matrix.example.org'],
      ['a query', 'https://matrix.example.org/?a=b'],
      ['an empty query', 'https://matrix.example.org/?'],
      ['a fragment', 'https://matrix.example.org/#room'],
      ['an empty fragment', 'https://matrix.example.org#'],
      ['white space inside', 'https://matrix .example.org'],
      ['backslashes', 'https:\\\\matrix.example.org'],
      ['an invalid port', 'https://matrix.example.org:port'],
    ])('reports "invalid" for %s', (_name, value) => {
      expect(parseChatConfig({homeserverUrl: value})).toEqual({
        ok: false,
        homeserverUrlProblem: 'invalid',
      });
    });
  });

  describe('address of Element Web', () => {
    it.each([
      ['is not given', {homeserverUrl}],
      ['is null', {homeserverUrl, elementWebUrl: null}],
      ['is empty', {homeserverUrl, elementWebUrl: ''}],
    ])('has no link and no problem when it %s', (_name, raw) => {
      expect(parseChatConfig(raw)).toEqual({ok: true, config: {homeserverUrl, notifications: true}});
    });

    it.each([
      ['a number', 1],
      ['http for another host', 'http://element.example.org'],
      ['credentials', 'https://user:secret@element.example.org'],
      ['a query', 'https://element.example.org/?x=1'],
      ['no address at all', 'element'],
    ])('keeps the app usable without the link when it is %s', (_name, elementWebUrl) => {
      expect(parseChatConfig({homeserverUrl, elementWebUrl})).toEqual({
        ok: true,
        config: {homeserverUrl, notifications: true},
        elementWebUrlProblem: 'invalid',
      });
    });

    it('normalizes the address', () => {
      expect(
        parseChatConfig({homeserverUrl, elementWebUrl: 'https://example.org/element/'}),
      ).toMatchObject({config: {elementWebUrl: 'https://example.org/element'}});
    });

    it('does not make up for an invalid address of the homeserver', () => {
      expect(
        parseChatConfig({homeserverUrl: 'nope', elementWebUrl: 'https://element.example.org'}),
      ).toEqual({ok: false, homeserverUrlProblem: 'invalid'});
    });
  });
});
