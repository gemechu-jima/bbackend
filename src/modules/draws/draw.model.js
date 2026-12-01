const { DataTypes } = require('sequelize');
const { sequelize } = require('../../config/database');

const Draw = sequelize.define('Draw', {
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
  gameId: { type: DataTypes.INTEGER, allowNull: false },
  status: {
    type: DataTypes.ENUM('COMPLETED', 'VOID'),
    defaultValue: 'COMPLETED',
    allowNull: false,
  },
  winners: {
    type: DataTypes.JSON, // [{ place, numberId, number, userId, displayName, prizeAmount }]
    allowNull: false,
  },
  confirmedCount: { type: DataTypes.INTEGER, allowNull: false },
  totalSales: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  commissionAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  prizePool: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  seedHash: { type: DataTypes.STRING(64), allowNull: false },
  seedRevealed: {
    type: DataTypes.TEXT,
    allowNull: false,
    comment: 'The seed, revealed after the draw so anyone can verify it against seedHash',
  },
  drawnBy: { type: DataTypes.INTEGER, allowNull: false },
  voidReason: { type: DataTypes.TEXT, allowNull: true },
  voidedBy: { type: DataTypes.INTEGER, allowNull: true },
  voidedAt: { type: DataTypes.DATE, allowNull: true },
}, {
  tableName: 'draws',
  timestamps: true,
  indexes: [
    // only ONE completed draw per game; VOID draws are kept as history
    { unique: true, fields: ['game_id'], where: { status: 'COMPLETED' } },
  ],
});

module.exports = Draw;