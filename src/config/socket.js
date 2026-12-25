const { Server } = require("socket.io");

let ioInstance = null;

function initSocket(httpServer) {
  ioInstance = new Server(httpServer, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"],
    },
  });

  ioInstance.on("connection", (socket) => {
    socket.on("join:game", (gameId) => {
      socket.join(`game:${gameId}`);
    });

    socket.on("leave:game", (gameId) => {
      socket.leave(`game:${gameId}`);
    });
  });

  return ioInstance;
}

function getIO() {
  return ioInstance;
}

module.exports = { initSocket, getIO };
