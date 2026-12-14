// ─────────────────────────────────────────────────────────────
// auth.js — access rules for the REST API and the WebSocket handshake
//
// Roles:
//   public (no token)     — anyone can VIEW the dashboard: GET/HEAD only,
//                           mutations get 403, diagnostic routes get 401
//   viewer (VIEWER_TOKEN) — GET/HEAD only, diagnostics included
//   admin  (ADMIN_TOKEN)  — full access, every method
//
// Viewing needs no token. Anything that changes state — sending Gmail,
// writing to HubSpot, editing or deleting records, triggering syncs, calling
// the AI — still needs the admin token.
//
// Built as a factory rather than reading process.env at module load so
// tests can exercise every combination without mutating the environment.
// ─────────────────────────────────────────────────────────────

const crypto = require('crypto');

const READ_METHODS = new Set(['GET', 'HEAD']);

// Raw HubSpot dumps used for debugging. The dashboard page never calls them,
// and they spend HubSpot API quota, so public viewers cannot reach them.
// Paths are relative to the /api mount point.
function isDiagnostic(path) {
  if (typeof path !== 'string') return false;
  return path.startsWith('/sync/') || /\/debug(\/|$)/.test(path);
}

function createAuth(adminToken, viewerToken) {
  // ADMIN_TOKEN alone arms the gate. A VIEWER_TOKEN with no ADMIN_TOKEN would
  // leave no way in at full privilege, so it is ignored in that case — as is a
  // viewer token that duplicates the admin one, which would silently demote it.
  const enabled = Boolean(adminToken);
  const viewer  = enabled && viewerToken && viewerToken !== adminToken ? viewerToken : null;

  function matches(supplied, expected) {
    if (!expected) return false;
    if (typeof supplied !== 'string' || supplied.length === 0) return false;
    const a = Buffer.from(supplied);
    const b = Buffer.from(expected);
    // timingSafeEqual throws on length mismatch, so compare lengths first.
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function isBlank(supplied) {
    return supplied === undefined || supplied === null || supplied === '';
  }

  // 'open' when unconfigured; otherwise 'admin' | 'viewer' | 'public' | null.
  // No token at all is a public viewer. A token that is present but wrong is
  // rejected outright (null), so a mistyped or rotated token is reported
  // instead of silently dropping to read-only.
  function roleFor(supplied) {
    if (!enabled) return 'open';
    if (isBlank(supplied))             return 'public';
    if (matches(supplied, adminToken)) return 'admin';
    if (matches(supplied, viewer))     return 'viewer';
    return null;
  }

  function authorize(supplied) {
    return roleFor(supplied) !== null;
  }

  function middleware(req, res, next) {
    const role = roleFor(req.get('X-Admin-Token'));
    if (!role) return res.status(401).json({ error: 'Unauthorized' });
    if ((role === 'viewer' || role === 'public') && !READ_METHODS.has(req.method)) {
      return res.status(403).json({ error: 'Read-only access — this action needs the admin token' });
    }
    if (role === 'public' && isDiagnostic(req.path)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    req.authRole = role;
    next();
  }

  // Browsers cannot set headers on a WebSocket handshake, so the token rides
  // in the query string. The socket only pushes the same state snapshot that
  // GET /api/state returns, so a public viewer may connect too.
  function authorizeSocket(reqUrl, host) {
    if (!enabled) return true;
    try {
      return authorize(new URL(reqUrl, `http://${host || 'localhost'}`).searchParams.get('token'));
    } catch {
      return false;
    }
  }

  return { enabled, roleFor, authorize, middleware, authorizeSocket };
}

module.exports = { createAuth, isDiagnostic };
