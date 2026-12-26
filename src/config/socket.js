const { Server } = require("socket.io");

let ioInstance = null;

function initSocket(httpServer) {
  if (ioInstance) return ioInstance;

  ioInstance = new Server(httpServer, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"],
    },
  });

  ioInstance.on("connection", (socket) => {
    console.log(`[Socket.IO] Connected: ${socket.id}`);

    socket.on("join:game", (gameId) => {
      const room = `game:${gameId}`;
      socket.join(room);
      const size = ioInstance.sockets.adapter.rooms.get(room)?.size || 0;
      console.log(`[Socket.IO] ${socket.id} joined ${room} (clients: ${size})`);
    });

    socket.on("leave:game", (gameId) => {
      socket.leave(`game:${gameId}`);
    });

    socket.on("disconnect", (reason) => {
      console.log(`[Socket.IO] Disconnected: ${socket.id} (${reason})`);
    });
  });

  return ioInstance;
}

function getIO() {
  return ioInstance;
}

module.exports = { initSocket, getIO };
