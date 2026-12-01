const { DataTypes } = require('sequelize');
const { sequelize } = require('../../config/database');

const Order = sequelize.define('Order', {
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
  userId: { type: DataTypes.INTEGER, allowNull: false },
  gameId: { type: DataTypes.INTEGER, allowNull: false },
  quantity: { type: DataTypes.INTEGER, allowNull: false, validate: { min: 1 } },
  totalAmount: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  status: {
    type: DataTypes.ENUM('PENDING_PAYMENT', 'UNDER_REVIEW', 'PAID', 'REJECTED', 'EXPIRED', 'REFUNDED'),
    defaultValue: 'PENDING_PAYMENT',
    allowNull: false,
  },
  expiresAt: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: 'Payment deadline. Set to null when a proof is submitted',
  },
}, {
  tableName: 'orders',
  timestamps: true,
  indexes: [
    { fields: ['user_id'] },
    { fields: ['game_id', 'status'] },
    { fields: ['status', 'expires_at'] },
  ],
});

module.exports = Order;