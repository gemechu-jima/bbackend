const { WebSocketServer, WebSocket } = require('ws');
const jwt = require('jsonwebtoken');

const JWT_SECRET =
  process.env.JWT_SECRET || 'super_secret_bingo_jwt_key_2026_change_in_production';

let wss = null;

/**
 * Attach a WebSocket server at /ws to the existing HTTP server.
 */
function initRealtime(httpServer) {
  if (wss) return wss;

  // Use noServer: true so ws only handles /ws upgrades and NEVER destroys Socket.IO upgrades (/socket.io)
  wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws') return;
    } catch {
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;

    // Authenticate socket via ?token=<JWT>
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const token = url.searchParams.get('token');
      if (token) {
        const decoded = jwt.verify(token, JWT_SECRET);
        ws.userId = Number(decoded.id);
        ws.role = decoded.role;
      }
    } catch {
      // Unauthenticated sockets still receive public number updates
    }

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('error', (err) => {
      console.error('[WS] Client error:', err.message);
    });

    ws.send(JSON.stringify({ event: 'CONNECTED', timestamp: Date.now() }));
  });

  // Periodic heartbeat to clean up dead mobile/browser sockets
  const interval = setInterval(() => {
    if (!wss) return;
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) return ws.terminate();
      ws.isAlive = false;
      ws.ping();
    });
  }, 30000);

  wss.on('close', () => {
    clearInterval(interval);
  });

  console.log('🔌 WebSocket real-time server attached at /ws');
  return wss;
}

function broadcast(event, data) {
  if (!wss) return;
  const payload = JSON.stringify({
    event,
    data,
    timestamp: Date.now(),
  });

  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

// Send a targeted event to a specific user (all their open browser tabs / mobile devices)
function sendToUser(userId, event, data) {
  if (!wss || !userId) return;
  const targetId = Number(userId);
  const payload = JSON.stringify({
    event,
    data,
    timestamp: Date.now(),
  });

  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN && client.userId === targetId) {
      client.send(payload);
    }
  });
}

function broadcastNumberUpdate({ gameId, numberId, number = null, status }) {
  broadcast('NUMBER_UPDATED', {
    gameId: Number(gameId),
    numberId: Number(numberId),
    number: number !== null ? Number(number) : null,
    status,
  });
}

function broadcastNumbersRefresh(gameId = null) {
  broadcast('NUMBERS_REFRESH', {
    gameId: gameId ? Number(gameId) : null,
  });
}

module.exports = {
  initRealtime,
  broadcast,
  sendToUser,
  broadcastNumberUpdate,
  broadcastNumbersRefresh,
};