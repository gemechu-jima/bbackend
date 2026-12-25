require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const { sequelize } = require('./modules');
const { startExpiryCron } = require('./tasks/expiry.task');
const { startKeepAlive } = require('./tasks/keepAlive.task');
const { initRealtime } = require('./utils/realtime');
// Import modular routers
const userRouter = require('./modules/users/user.router');
const gameRouter = require('./modules/games/game.router');
const numberRouter = require('./modules/numbers/number.router');
const paymentRouter = require('./modules/payments/payment.router');
const drawRouter = require('./modules/draws/draw.router');
const notificationRouter = require('./modules/notifications/notification.router');
const settingRouter = require('./modules/setting/setting.router');
const aiRouter = require('./utils/Ai');
const pollRoutes = require("./poll/poll.routes");
const { initSocket } = require("./config/socket");
const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

// Middleware
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));


app.use(express.json());
app.use(express.urlencoded({ extended: true }));
  const httpServer = http.createServer(app);
  initSocket(httpServer);

// Serve uploaded payment screenshots statically
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));
// Health check
let dbReady = false;

app.get('/health', (req, res) => {
  res.status(dbReady ? 200 : 503).json({
    status: dbReady ? 'ok' : 'starting',
    timestamp: new Date().toISOString(),
    dialect: sequelize.getDialect(),
  });
});



// Helper function to mount routes on both /api and /api/v1
function registerRoutes(prefix) {
  app.use(`${prefix}/users`, userRouter);
  app.use(`${prefix}/games`, gameRouter);
  app.use(`${prefix}/numbers`, numberRouter);
  app.use(`${prefix}/payments`, paymentRouter);
  app.use(`${prefix}/draws`, drawRouter);
  app.use(`${prefix}/notifications`, notificationRouter);
  app.use(`${prefix}/settings`, settingRouter);
  app.use(`${prefix}/ai`, aiRouter);
  app.use(`${prefix}/poll`, pollRoutes);
}

// Mount on /api and /api/v1
registerRoutes('/api');
registerRoutes('/api/v1');

// Root endpoint
app.get('/', (req, res) => {
  res.json({
    name: 'Bingo Game Management API',
    version: '1.0.0',
    documentation: 'Mounting modular endpoints on /api and /api/v1',
    dialect: process.env.DB_DIALECT || 'mysql',
    modules: ['users', 'games', 'numbers', 'payments', 'draws', 'notifications', 'settings', 'audit'],
  });
});

// Centralized error handling middleware
app.use((err, req, res, next) => {
  console.error('API Error:', err);
  res.status(err.status || 500).json({
    message: err.message || 'Internal Server Error',
    ...(err.data ? err.data : {}),
  });
});

// Start Server & Sync Database
async function startServer() {
  const httpServer = http.createServer(app);

  httpServer.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`❌ Port ${PORT} is already in use. Stop the other process or change PORT.`);
    } else {
      console.error('❌ Server error:', err);
    }
    process.exit(1);
  });

  httpServer.listen(PORT, HOST, () => {
    console.log(`🚀 Server listening on http://localhost:${PORT} (database connecting...)`);
  });

  try {
    await sequelize.authenticate();
    console.log('✅ Database connected.');

    // alter is opt-in: only when DB_SYNC_ALTER=true in your local .env
    await sequelize.sync({ alter: process.env.DB_SYNC_ALTER === 'true' });
    console.log('✅ Sequelize models synchronized.');

    initRealtime(httpServer);
    startExpiryCron();
    startKeepAlive();

    dbReady = true;
    console.log('✅ Server is ready.');
  } catch (err) {
    console.error('❌ Startup failed:', err.parent?.code || err.original?.code || err.name);
    console.error('🔍 Details:', err.parent || err.original || err);
    // /health stays 503 so you can see the server is up but the database is not
  }
}

startServer();
