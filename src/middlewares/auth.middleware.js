const jwt = require('jsonwebtoken');
const User = require('../modules/users/user.model');

const JWT_SECRET =
  process.env.JWT_SECRET || 'super_secret_bingo_jwt_key_2026_change_in_production';

const lastActiveWriteCache = new Map(); // userId -> timestamp (ms)
const THROTTLE_MS = 60_000; // 60 seconds

function recordUserActivity(decoded) {
  if (!decoded?.id) return;

  const nowMs = Date.now();
  const prevWriteMs = lastActiveWriteCache.get(decoded.id) || 0;

  if (nowMs - prevWriteMs > THROTTLE_MS) {
    lastActiveWriteCache.set(decoded.id, nowMs);
    User.update(
      { lastActiveAt: new Date(nowMs) },
      { where: { id: decoded.id }, silent: true }
    ).catch(() => {});
  }
}

function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Authorization header missing or invalid' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    recordUserActivity(decoded);
    next();
  } catch (err) {
    return res.status(401).json({ message: 'Token is invalid or expired' });
  }
}

function optionalAuthenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next();
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    recordUserActivity(decoded);
  } catch (err) {
    // Ignore invalid/expired token in optional mode
  }
  next();
}

function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Unauthenticated' });
    }
    if (req.user.role !== role) {
      return res.status(403).json({ message: `Access denied. Requires role: ${role}` });
    }
    next();
  };
}

module.exports = { authenticate, optionalAuthenticate, requireRole };

