import {
  defaultSearchMinLength,
  graphUserSearch,
  type UserSearchFn,
} from '../../src/ui/userSearch';

export type MockDirectoryUser = {
  id: string;
  displayName: string;
  username: string;
  mail?: string;
};

export type MockDirectoryResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

type GraphUser = {
  displayName?: string;
  id?: string;
  onPremisesSamAccountName?: string;
  userType?: string;
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};

function compareDisplayNames(left: MockDirectoryUser, right: MockDirectoryUser): number {
  const a = left.displayName.toLowerCase();
  const b = right.displayName.toLowerCase();
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Mocked OpenCloud Graph user search. `respond` is synchronous so a Playwright
 * route can pass its result directly to `route.fulfill`; `search` is the same
 * directory as a UserSearchFn for unit tests.
 */
export function createMockUserDirectory(options: {minLength?: number} = {}) {
  const minLength =
    options.minLength !== undefined && Number.isInteger(options.minLength) && options.minLength > 0
      ? options.minLength
      : defaultSearchMinLength;
  const users = new Map<string, MockDirectoryUser>();
  /** Trimmed search terms of requests that carried `$search`, including rejected ones. */
  const requests: string[] = [];
  let failing = false;

  const json = (status: number, body: unknown): MockDirectoryResponse => ({
    status,
    headers: {...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
    body: JSON.stringify(body),
  });
  const error = (status: number, code: string, message: string): MockDirectoryResponse =>
    json(status, {error: {code, message}});

  function addUser(user: MockDirectoryUser): void {
    users.set(user.id, {...user});
  }

  function searchTerm(raw: string): string {
    const unquoted =
      raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    return unquoted.trim();
  }

  /** Answers `GET /graph/v1.0/users`, including OpenCloud's access denied answers. */
  function respond(request: {method: string; url: string}): MockDirectoryResponse {
    const url = new URL(request.url, 'https://directory.invalid');
    if (request.method !== 'GET' || url.pathname !== '/graph/v1.0/users') {
      return error(404, 'notFound', 'Not the mocked user directory');
    }

    const rawSearch = url.searchParams.get('$search');
    if (rawSearch === null) {
      return error(403, 'accessDenied', 'search term is required');
    }
    const term = searchTerm(rawSearch);
    requests.push(term);
    if (term.length < minLength) {
      return error(403, 'accessDenied', 'search term too short');
    }
    if (failing) return error(500, 'generalException', 'Mocked directory failure');

    const foldedTerm = term.toLowerCase();
    let hits = [...users.values()].filter((user) =>
      [user.displayName, user.username, user.mail ?? ''].some((value) =>
        value.toLowerCase().includes(foldedTerm),
      ),
    );

    const orderBy = url.searchParams.get('$orderby');
    if (orderBy === 'displayName' || orderBy === 'displayName desc') {
      const direction = orderBy === 'displayName desc' ? -1 : 1;
      hits = hits
        .map((user, index) => ({user, index}))
        .sort((a, b) => direction * compareDisplayNames(a.user, b.user) || a.index - b.index)
        .map(({user}) => user);
    }

    const value: GraphUser[] = hits.map((user) => ({
      displayName: user.displayName,
      id: user.id,
      onPremisesSamAccountName: user.username,
      userType: 'Member',
    }));
    return json(200, {value});
  }

  function setFailing(value: boolean): void {
    failing = value;
  }

  const aborted = () => new DOMException('The request was aborted', 'AbortError');
  const search: UserSearchFn = graphUserSearch(async (listOptions, requestOptions) => {
    const signal = requestOptions?.signal;
    if (signal?.aborted) throw aborted();
    const params = new URLSearchParams();
    if (listOptions.search !== undefined) params.set('$search', listOptions.search);
    if (listOptions.orderBy !== undefined) {
      params.set('$orderby', listOptions.orderBy.join(','));
    }
    const response = respond({
      method: 'GET',
      url: `https://directory.invalid/graph/v1.0/users?${params}`,
    });
    if (signal?.aborted) throw aborted();
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`The user directory answered with status ${response.status}`);
    }
    return (JSON.parse(response.body) as {value: GraphUser[]}).value;
  });

  return {addUser, respond, requests, setFailing, search};
}

export type MockUserDirectory = ReturnType<typeof createMockUserDirectory>;
