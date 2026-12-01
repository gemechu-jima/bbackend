const { DataTypes } = require('sequelize');
const { sequelize } = require('../../config/database');

const GameNumber = sequelize.define('GameNumber', {
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
  gameId: { type: DataTypes.INTEGER, allowNull: false },
  number: {
    type: DataTypes.INTEGER,
    allowNull: false,
    validate: { min: 1 },
  },
  status: {
    type: DataTypes.ENUM('AVAILABLE', 'RESERVED', 'CONFIRMED'),
    defaultValue: 'AVAILABLE',
    allowNull: false,
  },
  userId: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  createdById: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  confirmedById: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  reservedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
  confirmedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
  expiresAt: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
    comment: 'Null when AVAILABLE, CONFIRMED, or payment proof is under review',
  },
}, {
  tableName: 'game_numbers',
  timestamps: true,
  indexes: [
    { unique: true, fields: ['game_id', 'number'] },
    { fields: ['game_id', 'status'] },
    { fields: ['user_id'] },
    { fields: ['status', 'expires_at'] },
  ],
  validate: {
   slotIsConsistent() {
  if (this.status === 'AVAILABLE') {
    if (this.userId !== null && this.userId !== undefined) {
      throw new Error('AVAILABLE number cannot have a holder');
    }
  } else if (this.status === 'RESERVED') {
    if (this.userId === null || this.userId === undefined) {
      throw new Error('RESERVED number must have a holder');
    }
  } else if (this.status === 'CONFIRMED') {
    if (this.userId === null || this.userId === undefined) {
      throw new Error('CONFIRMED number must have a holder');
    }
  }
}
  },
});

module.exports = GameNumber;