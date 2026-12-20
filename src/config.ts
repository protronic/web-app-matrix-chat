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
  /**
   * OpenCloud username of the assistant account. Kept independently so its derived
   * Matrix ID can be excluded even when the ID list is missing or invalid.
   */
  assistantUser?: string;
  /** Complete assistant Matrix IDs; present only when the whole list is valid. */
  assistantMatrixIds?: string[];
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

const matrixLocalpart = /^[a-z0-9._=\-/+]+$/;
const matrixIdEncoder = new TextEncoder();

function validMatrixPort(port: string | undefined): boolean {
  // The Matrix grammar allows one to five digits; it does not impose a range.
  return port === undefined || /^[0-9]{1,5}$/.test(port);
}

function validMatrixHostname(hostname: string): boolean {
  if (hostname.length === 0 || hostname.length > 255) return false;
  const labels = hostname.split('.');
  // An IPv4-looking address must be four decimal octets in range, not a DNS name.
  if (labels.length === 4 && labels.every((label) => /^[0-9]+$/.test(label))) {
    return labels.every(
      (label) => label.length <= 3 && Number(label) >= 0 && Number(label) <= 255,
    );
  }
  // DNS names use conventional host labels. Letter case is significant in MXIDs,
  // so this check deliberately does not normalize the server name.
  return labels.every(
    (label) =>
      label.length > 0 &&
      label.length <= 63 &&
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label),
  );
}

function validMatrixServerName(serverName: string): boolean {
  if (serverName.startsWith('[')) {
    const match = /^\[([0-9a-f:.]+)\](?::([0-9]{1,5}))?$/i.exec(serverName);
    if (!match || !validMatrixPort(match[2])) return false;
    try {
      // URL supplies the RFC 3513 IPv6 syntax check, including embedded IPv4.
      new URL(`https://[${match[1]}]/`);
      return true;
    } catch {
      return false;
    }
  }

  const separator = serverName.indexOf(':');
  // An unbracketed IPv6 address and an empty or repeated port are invalid.
  if (separator !== serverName.lastIndexOf(':')) return false;
  const hostname = separator === -1 ? serverName : serverName.slice(0, separator);
  const port = separator === -1 ? undefined : serverName.slice(separator + 1);
  return validMatrixPort(port) && validMatrixHostname(hostname);
}

/** Validates a complete current Matrix user ID without changing its letter case. */
function isCompleteMatrixUserId(raw: unknown): raw is string {
  if (typeof raw !== 'string' || matrixIdEncoder.encode(raw).length > 255) return false;
  const separator = raw.indexOf(':');
  if (!raw.startsWith('@') || separator <= 1) return false;
  return (
    matrixLocalpart.test(raw.slice(1, separator)) &&
    validMatrixServerName(raw.slice(separator + 1))
  );
}

/** Returns a trimmed, non-blank OpenCloud username, or null for an invalid value. */
export function parseAssistantUser(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const username = raw.trim();
  return username === '' ? null : username;
}

/** Returns a copied valid list of one to ten distinct complete Matrix IDs, or null. */
export function parseAssistantMatrixIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) return null;
  const ids: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < raw.length; index += 1) {
    const id: unknown = raw[index];
    // Matrix IDs and their server-name portion are case-sensitive. Consequently
    // only exact duplicates are rejected; no identifier is lowercased here.
    if (!isCompleteMatrixUserId(id) || seen.has(id)) return null;
    seen.add(id);
    ids.push(id);
  }
  return ids;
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
  const config: ChatConfig = {
    homeserverUrl: homeserver.url,
    notifications: parseNotifications(values.notifications),
  };
  if ('url' in elementWeb) config.elementWebUrl = elementWeb.url;
  const assistantUser = parseAssistantUser(values.assistantUser);
  if (assistantUser !== null) config.assistantUser = assistantUser;
  const assistantMatrixIds = parseAssistantMatrixIds(values.assistantMatrixIds);
  if (assistantMatrixIds !== null) config.assistantMatrixIds = assistantMatrixIds;

  const result: ChatConfigResult = {ok: true, config};
  if ('problem' in elementWeb && elementWeb.problem === 'invalid') {
    result.elementWebUrlProblem = 'invalid';
  }
  return result;
}
