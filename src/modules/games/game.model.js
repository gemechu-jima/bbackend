const { DataTypes } = require('sequelize');
const { sequelize } = require('../../config/database');

const PRIZE_PLACES = ['first', 'second', 'third', 'fourth'];

const Game = sequelize.define('Game', {
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
  title: {
    type: DataTypes.STRING(255),
    allowNull: false,
    validate: { notEmpty: true },
  },
  totalNumbers: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 50,
    validate: { min: 1, max: 1000 },
  },
  status: {
    type: DataTypes.ENUM('PENDING', 'ACTIVE', 'DRAWING', 'COMPLETED', 'CANCELLED'),
    defaultValue: 'PENDING',
    allowNull: false,
  },
  numberPrice: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
    defaultValue: 100.0,
    validate: { min: 0.01 },
  },
  maxNumbersPerPlayer: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 10,
    validate: { min: 1 },
    comment: 'Maximum numbers a single player can reserve/buy in this game',
  },
  reservationMinutes: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 10,
    validate: { min: 1, max: 60 },
  },
  commissionPercent: {
    type: DataTypes.DECIMAL(5, 2),
    allowNull: false,
    defaultValue: 10.0,
    validate: { min: 0, max: 100 },
    comment: 'Platform share of total confirmed sales',
  },
  prizeDistribution: {
    type: DataTypes.JSON,
    allowNull: false,
    defaultValue: () => ({ first: 50, second: 30, third: 20 }),
    comment: 'Percent of the PRIZE POOL (sales minus commission) per place. Must add up to 100',
    validate: {
      isValidDistribution(value) {
        if (!value || typeof value !== 'object') {
          throw new Error('prizeDistribution must be an object');
        }
        let total = 0;
        for (const [place, pct] of Object.entries(value)) {
          if (!PRIZE_PLACES.includes(place)) throw new Error(`Unknown prize place: ${place}`);
          if (typeof pct !== 'number' || pct < 0) throw new Error(`Invalid percent for ${place}`);
          total += pct;
        }
        if (Math.abs(total - 100) > 0.001) {
          throw new Error('prizeDistribution must add up to 100');
        }
      },
    },
  },
  minConfirmedToDraw: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 30,
    validate: { min: 1 },
    comment: 'Minimum confirmed numbers required to draw; otherwise cancel and refund',
  },
  drawAt: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: 'Scheduled date and time of the draw',
  },
  autoDraw: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
    comment: 'If true, server draws automatically at drawAt; if false, admin starts manually',
  },
  onePrizePerPlayer: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
    comment: 'If true, one player cannot win more than one prize place',
  },
  salesClosedAt: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: 'Set when sales are closed (manual or automatic). Null = sales still open',
  },
  seedHash: {
    type: DataTypes.STRING(64),
    allowNull: true,
    comment: 'SHA-256 of the draw seed, published when sales open',
  },
  drawSeed: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'SERVER ONLY. Secret draw seed. Never return it in any API before the draw',
  },

  createdBy: { type: DataTypes.INTEGER, allowNull: false },
  imageUrl: {
  type: DataTypes.STRING(500), // or DataTypes.TEXT
  allowNull: true,
  defaultValue: null,
},

}, {
  tableName: 'games',
  timestamps: true,
  // drawSeed is hidden by default. Use Game.scope('withSeed') only inside the draw service.
  defaultScope: { attributes: { exclude: ['drawSeed'] } },
  scopes: { withSeed: {} },
  indexes: [{ fields: ['status'] }, { fields: ['draw_at'] }],
  validate: {
    rulesAreConsistent() {
      if (this.minConfirmedToDraw > this.totalNumbers) {
        throw new Error('minConfirmedToDraw cannot be bigger than totalNumbers');
      }
      if (this.maxNumbersPerPlayer > this.totalNumbers) {
        throw new Error('maxNumbersPerPlayer cannot be bigger than totalNumbers');
      }
      if (this.autoDraw && !this.drawAt) {
        throw new Error('drawAt is required when autoDraw is true');
      }
    },
  },
});

Game.PRIZE_PLACES = PRIZE_PLACES;
module.exports = Game;