const { DataTypes } = require("sequelize");
const { sequelize } = require('../../config/database');

const PollArchive = sequelize.define(
  "PollArchive",
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    winnerOption: {
      type: DataTypes.STRING(50),
      allowNull: false,
      field: "winner_option", // 'phone' | 'house' | 'car' | 'laptop'
    },
    counts: {
      type: DataTypes.JSON, // { phone: 12, car: 5, house: 3, laptop: 2 }
      allowNull: false,
    },
    totalVotes: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "total_votes",
    },
    closedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "closed_by",
    },
  },
  {
    tableName: "poll_archives",
    timestamps: true,
    createdAt: "closed_at",
    updatedAt: false,
  }
);

module.exports = PollArchive;
