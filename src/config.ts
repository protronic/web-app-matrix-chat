/**
 * Configuration of the app, set by the administrator under `config` of the app
 * in `apps.yaml`. OpenCloud Web passes it as `applicationConfig` to `setup`.
 */
export type ChatConfig = {
  /** Base address of the Matrix homeserver, without a trailing slash. */
  homeserverUrl: string;
  /** Base address of Element Web, without a trailing slash; absent when not configured or invalid. */
  elementWebUrl?: string;
  /** Background reconciliation of unread counters, display in the header, and browser notifications; on by default. */
  notifications: boolean;
};

/** Why an address can't be used: not given at all, or given but not acceptable. */
export type ConfigProblem = 'missing' | 'invalid';

/**
 * Outcome of the check. Narrow with `result.ok === true` or `=== false`: the
 * tsconfig of OpenCloud has `strictNullChecks` off, a plain `if (result.ok)` does not narrow.
 */
export type ChatConfigResult =
  | {
      ok: true;
      config: ChatConfig;
      /** Set when an address of Element Web is given but invalid; the app works without the link. */
      elementWebUrlProblem?: 'invalid';
    }
  | {
      ok: false;
      /** What is wrong with the address of the homeserver. */
      homeserverUrlProblem: ConfigProblem;
    };

type UrlResult = {url: string} | {problem: ConfigProblem};

/**
 * `http:` is accepted for the own machine only: browsers treat these hosts as
 * secure, and development setups and the test harness have no certificate.
 */
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

function parseBaseUrl(raw: unknown): UrlResult {
  if (raw === undefined || raw === null) return {problem: 'missing'};
  if (typeof raw !== 'string') return {problem: 'invalid'};
  const text = raw.trim();
  if (text === '') return {problem: 'missing'};

  // Absolute addresses only; `new URL` would also accept forms like `https:host`.
  if (!/^https?:\/\/[^/]/i.test(text)) return {problem: 'invalid'};
  // An empty query or fragment is not visible in the parsed address, so look at the text.
  if (/[?#\\\s]/.test(text)) return {problem: 'invalid'};

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return {problem: 'invalid'};
  }
  if (url.protocol !== 'https:' && !loopbackHosts.has(url.hostname)) return {problem: 'invalid'};
  // Also catches an empty user name, which the parsed address would not show.
  if (url.username !== '' || url.password !== '' || text.includes('@')) {
    return {problem: 'invalid'};
  }

  return {url: url.origin + url.pathname.replace(/\/+$/, '')};
}

/** Only an explicit boolean or string `false` disables notifications. */
function parseNotifications(raw: unknown): boolean {
  if (raw === false) return false;
  return typeof raw !== 'string' || raw.trim().toLowerCase() !== 'false';
}

/**
 * Checks the raw configuration of the app. Never throws: what the administrator
 * wrote may be anything.
 */
export function parseChatConfig(raw: unknown): ChatConfigResult {
  const values: Record<string, unknown> =
    typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};

  const homeserver = parseBaseUrl(values.homeserverUrl);
  if ('problem' in homeserver) return {ok: false, homeserverUrlProblem: homeserver.problem};

  const elementWeb = parseBaseUrl(values.elementWebUrl);
  const notifications = parseNotifications(values.notifications);
  if ('url' in elementWeb) {
    return {
      ok: true,
      config: {homeserverUrl: homeserver.url, elementWebUrl: elementWeb.url, notifications},
    };
  }
  const result: ChatConfigResult = {
    ok: true,
    config: {homeserverUrl: homeserver.url, notifications},
  };
  if (elementWeb.problem === 'invalid') result.elementWebUrlProblem = 'invalid';
  return result;
}
