const { DataTypes } = require('sequelize');
const { sequelize } = require('../../config/database');

const PROVIDERS = ['CBE', 'TELEBIRR', 'CBE_BIRR', 'AWASH', 'DASHEN', 'OTHER'];

const PaymentProof = sequelize.define('PaymentProof', {
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
  numberId: { type: DataTypes.INTEGER, allowNull: true },
  numberIds: {
    type: DataTypes.JSON,
    allowNull: false,
    defaultValue: [],
    comment: 'Array of GameNumber IDs covered by this payment proof',
  },
  userId: { type: DataTypes.INTEGER, allowNull: false },
  gameId: { type: DataTypes.INTEGER, allowNull: false },
  amount: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  provider: {
    type: DataTypes.STRING(50),
    allowNull: false,
    validate: { isIn: [PROVIDERS] },
  },
  transactionReference: {
    type: DataTypes.STRING(150),
    allowNull: false,
    set(value) {
      this.setDataValue('transactionReference', value == null ? null : String(value).trim().toUpperCase());
    },
  },
  proofUrl: { type: DataTypes.STRING(500), allowNull: false },
  status: {
    type: DataTypes.ENUM('UNDER_REVIEW', 'VERIFIED', 'REJECTED'),
    defaultValue: 'UNDER_REVIEW',
    allowNull: false,
  },
  reviewNote: { type: DataTypes.TEXT, allowNull: true },
  reviewedBy: { type: DataTypes.INTEGER, allowNull: true },
  reviewedAt: { type: DataTypes.DATE, allowNull: true },
}, {
  tableName: 'payment_proofs',
  timestamps: true,
  indexes: [
    { unique: true, fields: ['provider', 'transaction_reference'] },
    { fields: ['game_id', 'user_id'] },
    { fields: ['status', 'created_at'] },
  ],
});

PaymentProof.PROVIDERS = PROVIDERS;
module.exports = PaymentProof;