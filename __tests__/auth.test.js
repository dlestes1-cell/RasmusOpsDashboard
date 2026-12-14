const { createAuth } = require('../auth');

const TOKEN = 'correct-horse-battery-staple';

// Minimal express req/res doubles — enough for the middleware contract.
function mockReq(headerValue, method = 'GET', path = '/state') {
  return { method, path, get: (name) => (name === 'X-Admin-Token' ? headerValue : undefined) };
}

function mockRes() {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { res.body = payload; return res; };
  return res;
}

function runMiddleware(auth, headerValue, method = 'GET', path = '/state') {
  const res = mockRes();
  const req = mockReq(headerValue, method, path);
  let nextCalled = false;
  auth.middleware(req, res, () => { nextCalled = true; });
  return { nextCalled, res, req };
}

// ── Configured (ADMIN_TOKEN set) ─────────────────────────────────

describe('auth — token configured', () => {
  let auth;
  beforeEach(() => { auth = createAuth(TOKEN); });

  test('reports itself as enabled', () => {
    expect(auth.enabled).toBe(true);
  });

  test('authorizes the exact token', () => {
    expect(auth.authorize(TOKEN)).toBe(true);
  });

  test('rejects a wrong token of equal length', () => {
    const wrong = 'x'.repeat(TOKEN.length);
    expect(wrong.length).toBe(TOKEN.length);
    expect(auth.authorize(wrong)).toBe(false);
  });

  test('rejects a token that is a prefix of the real one', () => {
    expect(auth.authorize(TOKEN.slice(0, -1))).toBe(false);
  });

  test('rejects a token that extends the real one', () => {
    expect(auth.authorize(TOKEN + 'x')).toBe(false);
  });

  test('rejects non-string values without throwing', () => {
    for (const bad of [0, {}, [], true]) {
      expect(auth.authorize(bad)).toBe(false);
    }
  });

  test('treats an empty or missing token as a public viewer, not a rejection', () => {
    for (const blank of ['', undefined, null]) {
      expect(auth.roleFor(blank)).toBe('public');
      expect(auth.authorize(blank)).toBe(true);
    }
  });

  test('is case-sensitive', () => {
    expect(auth.authorize(TOKEN.toUpperCase())).toBe(false);
  });

  test('middleware calls next() with the correct header', () => {
    const { nextCalled, res } = runMiddleware(auth, TOKEN);
    expect(nextCalled).toBe(true);
    expect(res.statusCode).toBeNull();
  });

  test('middleware 401s with a wrong header', () => {
    const { nextCalled, res } = runMiddleware(auth, 'nope');
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'Unauthorized' });
  });

  test('middleware lets a GET through when the header is absent', () => {
    const { nextCalled, res, req } = runMiddleware(auth, undefined);
    expect(nextCalled).toBe(true);
    expect(res.statusCode).toBeNull();
    expect(req.authRole).toBe('public');
  });
});

// ── WebSocket handshake ──────────────────────────────────────────

describe('auth — websocket handshake', () => {
  let auth;
  beforeEach(() => { auth = createAuth(TOKEN); });

  test('accepts a correct token in the query string', () => {
    expect(auth.authorizeSocket(`/?token=${TOKEN}`, 'localhost:3000')).toBe(true);
  });

  test('accepts a url-encoded token', () => {
    const spicy = createAuth('a b&c=d');
    expect(spicy.authorizeSocket(`/?token=${encodeURIComponent('a b&c=d')}`, 'h')).toBe(true);
  });

  test('rejects a wrong token', () => {
    expect(auth.authorizeSocket('/?token=wrong', 'localhost:3000')).toBe(false);
  });

  test('accepts a handshake with no token at all (public viewer)', () => {
    expect(auth.authorizeSocket('/', 'localhost:3000')).toBe(true);
  });

  test('accepts an empty token param (public viewer)', () => {
    expect(auth.authorizeSocket('/?token=', 'localhost:3000')).toBe(true);
  });

  test('ignores other query params', () => {
    expect(auth.authorizeSocket(`/?a=1&token=${TOKEN}&b=2`, 'h')).toBe(true);
  });

  test('does not throw on a malformed url, and never grants a token role from one', () => {
    expect(() => auth.authorizeSocket('://::malformed', undefined)).not.toThrow();
    expect(auth.authorizeSocket('://::malformed?token=wrong', undefined)).toBe(false);
  });

  test('survives a missing host header', () => {
    expect(auth.authorizeSocket(`/?token=${TOKEN}`, undefined)).toBe(true);
  });
});

// ── Viewer role ──────────────────────────────────────────────────

const VIEWER = 'viewer-token-9f3a';

describe('auth — viewer role', () => {
  let auth;
  beforeEach(() => { auth = createAuth(TOKEN, VIEWER); });

  test('classifies each token', () => {
    expect(auth.roleFor(TOKEN)).toBe('admin');
    expect(auth.roleFor(VIEWER)).toBe('viewer');
    expect(auth.roleFor('neither')).toBeNull();
  });

  test.each(['GET', 'HEAD'])('viewer may %s', (method) => {
    const { nextCalled, res, req } = runMiddleware(auth, VIEWER, method);
    expect(nextCalled).toBe(true);
    expect(res.statusCode).toBeNull();
    expect(req.authRole).toBe('viewer');
  });

  test.each(['POST', 'PATCH', 'DELETE', 'PUT'])('viewer is 403d on %s', (method) => {
    const { nextCalled, res } = runMiddleware(auth, VIEWER, method);
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body.error).toMatch(/read-only/i);
  });

  test.each(['GET', 'POST', 'PATCH', 'DELETE'])('admin may still %s', (method) => {
    const { nextCalled, req } = runMiddleware(auth, TOKEN, method);
    expect(nextCalled).toBe(true);
    expect(req.authRole).toBe('admin');
  });

  test('an unknown token is 401, not 403, even on a mutation', () => {
    const { res } = runMiddleware(auth, 'bogus', 'POST');
    expect(res.statusCode).toBe(401);
  });

  test('viewer may open the websocket', () => {
    expect(auth.authorizeSocket(`/?token=${VIEWER}`, 'h')).toBe(true);
  });

  test('a viewer token identical to the admin token is ignored, not demoted', () => {
    const same = createAuth(TOKEN, TOKEN);
    expect(same.roleFor(TOKEN)).toBe('admin');
    expect(runMiddleware(same, TOKEN, 'POST').nextCalled).toBe(true);
  });

  test('a viewer token without an admin token does not arm the gate', () => {
    const viewerOnly = createAuth(undefined, VIEWER);
    expect(viewerOnly.enabled).toBe(false);
    expect(viewerOnly.roleFor(VIEWER)).toBe('open');
    expect(runMiddleware(viewerOnly, undefined, 'POST').nextCalled).toBe(true);
  });

  test('with no viewer token configured, only admin is accepted', () => {
    const adminOnly = createAuth(TOKEN);
    expect(adminOnly.roleFor(VIEWER)).toBeNull();
    expect(adminOnly.roleFor(TOKEN)).toBe('admin');
  });
});

// ── Unconfigured (local dev default) ─────────────────────────────

describe('auth — token not configured', () => {
  test.each([undefined, null, ''])('is disabled and open for %p', (value) => {
    const auth = createAuth(value);
    expect(auth.enabled).toBe(false);
    expect(auth.authorize(undefined)).toBe(true);
    expect(auth.authorize('anything')).toBe(true);
    expect(auth.authorizeSocket('/', 'h')).toBe(true);
    expect(runMiddleware(auth, undefined).nextCalled).toBe(true);
  });
});

// ── Public (no token) viewing ────────────────────────────────────

describe('auth — public viewing with ADMIN_TOKEN set', () => {
  let auth;
  beforeEach(() => { auth = createAuth(TOKEN, VIEWER); });

  test.each(['GET', 'HEAD'])('no token may %s dashboard data', (method) => {
    for (const path of ['/state', '/hubspot-active-projects', '/leader-stats', '/auth/role']) {
      const { nextCalled, req } = runMiddleware(auth, undefined, method, path);
      expect(nextCalled).toBe(true);
      expect(req.authRole).toBe('public');
    }
  });

  test.each(['POST', 'PATCH', 'DELETE', 'PUT'])('no token is 403d on %s', (method) => {
    for (const path of ['/projects/1', '/confirmations/1/send', '/email-tracking/1/send', '/sync/trigger', '/ai/summary']) {
      const { nextCalled, res } = runMiddleware(auth, undefined, method, path);
      expect(nextCalled).toBe(false);
      expect(res.statusCode).toBe(403);
    }
  });

  test.each([
    '/sync/debug', '/sync/test-contact', '/sync/pipelines', '/sync/stages/147097136',
    '/sync/deal-properties', '/sync/triage-debug/123', '/leader-stats/debug',
  ])('no token cannot GET diagnostic route %s', (path) => {
    const { nextCalled, res } = runMiddleware(auth, undefined, 'GET', path);
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  test('viewer and admin tokens can still GET diagnostic routes', () => {
    expect(runMiddleware(auth, VIEWER, 'GET', '/sync/debug').nextCalled).toBe(true);
    expect(runMiddleware(auth, TOKEN, 'GET', '/sync/debug').nextCalled).toBe(true);
  });

  test('a wrong token is still 401, not silently downgraded to public', () => {
    const { nextCalled, res } = runMiddleware(auth, 'stale-token', 'GET', '/state');
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(auth.authorizeSocket('/?token=stale-token', 'h')).toBe(false);
  });

  test('admin token still has full access', () => {
    const { nextCalled, req } = runMiddleware(auth, TOKEN, 'POST', '/confirmations/1/send');
    expect(nextCalled).toBe(true);
    expect(req.authRole).toBe('admin');
  });
});
