export type MockDriveItem = {name: string; kind: 'file' | 'folder'};

export type MockDriveItems = {
  setItem(id: string, item: MockDriveItem): void;
  /** Answer with this status instead (e.g. 404, 403, 500). */
  setStatus(id: string, status: number): void;
  /** Paths (pathname only) of the requests answered so far. */
  requests: string[];
  respond(request: {
    method: string;
    url: string;
  }): {status: number; headers: Record<string, string>; body: string};
};

export type MockDriveItemsResponse = ReturnType<MockDriveItems['respond']>;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};

function decodedSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Synchronous DriveItem fixture whose response can be passed to route.fulfill. */
export function createMockDriveItems(): MockDriveItems {
  const items = new Map<string, MockDriveItem>();
  const statuses = new Map<string, number>();
  const requests: string[] = [];

  const json = (status: number, body: unknown): MockDriveItemsResponse => ({
    status,
    headers: {...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
    body: JSON.stringify(body),
  });
  const error = (status: number): MockDriveItemsResponse =>
    json(status, {
      error: {
        code:
          status === 404 ? 'itemNotFound' : status === 403 ? 'accessDenied' : 'generalException',
        message: 'Mocked DriveItem response',
      },
    });

  function setItem(id: string, item: MockDriveItem): void {
    items.set(id, {...item});
  }

  function setStatus(id: string, status: number): void {
    statuses.set(id, status);
  }

  function respond(request: {method: string; url: string}): MockDriveItemsResponse {
    let url: URL;
    try {
      url = new URL(request.url, 'https://drive-items.invalid');
    } catch {
      return error(400);
    }
    requests.push(url.pathname);
    if (request.method !== 'GET') return error(404);

    // OpenCloud 9.3 rejects single-item lookups on the old beta endpoint.
    if (/^\/graph\/v1beta1\/drives\/[^/]+\/items\/[^/]+$/.test(url.pathname)) {
      return json(400, {
        error: {code: 'invalidRequest', message: 'id does not belong to a share jail'},
      });
    }

    const match = url.pathname.match(/^\/graph\/v1\.0\/drives\/([^/]+)\/items\/([^/]+)$/);
    if (!match) return error(404);
    const driveId = decodedSegment(match[1]);
    const itemId = decodedSegment(match[2]);
    if (driveId === null || itemId === null) return error(400);

    const separator = itemId.indexOf('!');
    const expectedDriveId = separator === -1 ? itemId : itemId.slice(0, separator);
    if (driveId !== expectedDriveId) return error(404);

    const status = statuses.get(itemId);
    if (status !== undefined) return error(status);
    const item = items.get(itemId);
    if (!item) return error(404);

    return json(200, {
      id: itemId,
      name: item.name,
      ...(item.kind === 'folder'
        ? {folder: {}}
        : {file: {mimeType: 'application/octet-stream'}}),
    });
  }

  return {setItem, setStatus, requests, respond};
}
