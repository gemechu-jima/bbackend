const { sequelize, Sequelize } = require('../config/database');

const User = require('./users/user.model');
const Game = require('./games/game.model');
const GameNumber = require('./numbers/number.model');
const PaymentProof = require('./payments/payment.model');
const Draw = require('./draws/draw.model');
const AuditEvent = require('./audit/audit.model');
const Notification = require('./notifications/notification.model');
const Setting = require('./setting/setting.model');

// Game <-> GameNumbers
Game.hasMany(GameNumber, { foreignKey: 'gameId', as: 'numbers', onDelete: 'CASCADE' });
GameNumber.belongsTo(Game, { foreignKey: 'gameId', as: 'game' });

// User (PLAYER) <-> GameNumbers — who holds the number
User.hasMany(GameNumber, { foreignKey: 'userId', as: 'numbers' });
GameNumber.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// User (ADMIN) <-> GameNumbers — who created/seeded the number
User.hasMany(GameNumber, { foreignKey: 'createdById', as: 'createdNumbers' });
GameNumber.belongsTo(User, { foreignKey: 'createdById', as: 'createdByAdmin' });

// User (ADMIN) <-> GameNumbers — who confirmed or rejected the number
User.hasMany(GameNumber, { foreignKey: 'confirmedById', as: 'confirmedNumbers' });
GameNumber.belongsTo(User, { foreignKey: 'confirmedById', as: 'confirmedByAdmin' });

// GameNumber <-> PaymentProof
GameNumber.hasMany(PaymentProof, { foreignKey: 'numberId', as: 'paymentProofs' });
PaymentProof.belongsTo(GameNumber, { foreignKey: 'numberId', as: 'number' });

// User <-> PaymentProof
User.hasMany(PaymentProof, { foreignKey: 'userId', as: 'paymentProofs' });
PaymentProof.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// Game <-> PaymentProof
Game.hasMany(PaymentProof, { foreignKey: 'gameId', as: 'paymentProofs' });
PaymentProof.belongsTo(Game, { foreignKey: 'gameId', as: 'game' });

// User <-> Notifications
User.hasMany(Notification, { foreignKey: 'userId', as: 'notifications', onDelete: 'CASCADE' });
Notification.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// Game <-> Draws
Game.hasMany(Draw, { foreignKey: 'gameId', as: 'draws' });
Draw.belongsTo(Game, { foreignKey: 'gameId', as: 'game' });

module.exports = {
  sequelize,
  Sequelize,
  User,
  Game,
  GameNumber,
  PaymentProof,
  Draw,
  AuditEvent,
  Notification,
  Setting,
};


// const { sequelize, Sequelize } = require('../config/database');

// const User = require('./users/user.model');
// const Game = require('./games/game.model');
// const GameNumber = require('./numbers/number.model');
// const PaymentProof = require('./payments/payment.model');
// const Draw = require('./draws/draw.model');
// const AuditEvent = require('./audit/audit.model');
// const Notification = require('./notifications/notification.model');
// const Setting = require('./setting/setting.model');

// // ---------- Game <-> GameNumber ----------
// // CASCADE: an empty game can be deleted with its seeded numbers.
// // A game that has payment proofs is protected by the RESTRICT rules below.
// Game.hasMany(GameNumber, { foreignKey: 'gameId', as: 'numbers', onDelete: 'CASCADE' });
// GameNumber.belongsTo(Game, { foreignKey: 'gameId', as: 'game' });

// // ---------- User <-> GameNumber ----------
// // holder (PLAYER)
// User.hasMany(GameNumber, { foreignKey: 'userId', as: 'numbers', onDelete: 'RESTRICT' });
// GameNumber.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// // admin who seeded the number
// User.hasMany(GameNumber, { foreignKey: 'createdById', as: 'createdNumbers', onDelete: 'SET NULL' });
// GameNumber.belongsTo(User, { foreignKey: 'createdById', as: 'createdByAdmin' });

// // admin who verified the payment
// User.hasMany(GameNumber, { foreignKey: 'confirmedById', as: 'confirmedNumbers', onDelete: 'SET NULL' });
// GameNumber.belongsTo(User, { foreignKey: 'confirmedById', as: 'confirmedByAdmin' });

// // ---------- Game creator ----------
// User.hasMany(Game, { foreignKey: 'createdBy', as: 'createdGames', onDelete: 'RESTRICT' });
// Game.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' });

// // ---------- PaymentProof (money records: never cascade-delete) ----------
// GameNumber.hasMany(PaymentProof, { foreignKey: 'numberId', as: 'paymentProofs', onDelete: 'RESTRICT' });
// PaymentProof.belongsTo(GameNumber, { foreignKey: 'numberId', as: 'number' });

// User.hasMany(PaymentProof, { foreignKey: 'userId', as: 'paymentProofs', onDelete: 'RESTRICT' });
// PaymentProof.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// Game.hasMany(PaymentProof, { foreignKey: 'gameId', as: 'paymentProofs', onDelete: 'RESTRICT' });
// PaymentProof.belongsTo(Game, { foreignKey: 'gameId', as: 'game' });

// // admin who reviewed the proof
// User.hasMany(PaymentProof, { foreignKey: 'reviewedBy', as: 'reviewedProofs', onDelete: 'SET NULL' });
// PaymentProof.belongsTo(User, { foreignKey: 'reviewedBy', as: 'reviewer' });

// // ---------- Draw ----------
// Game.hasMany(Draw, { foreignKey: 'gameId', as: 'draws', onDelete: 'RESTRICT' });
// Draw.belongsTo(Game, { foreignKey: 'gameId', as: 'game' });

// User.hasMany(Draw, { foreignKey: 'drawnBy', as: 'draws', onDelete: 'RESTRICT' });
// Draw.belongsTo(User, { foreignKey: 'drawnBy', as: 'drawnByAdmin' });

// // ---------- Notification ----------
// User.hasMany(Notification, { foreignKey: 'userId', as: 'notifications', onDelete: 'CASCADE' });
// Notification.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// // ---------- Audit: association for includes only, no DB constraint ----------
// // An audit log must never block deleting or changing anything else.
// AuditEvent.belongsTo(User, { foreignKey: 'actorId', as: 'actor', constraints: false });

// module.exports = {
//   sequelize,
//   Sequelize,
//   User,
//   Game,
//   GameNumber,
//   PaymentProof,
//   Draw,
//   AuditEvent,
//   Notification,
//   Setting,
// };