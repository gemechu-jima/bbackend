const { DataTypes } = require("sequelize");
const sequelize = require("../../config/database"); // adjust path to your db config

const PollVote = sequelize.define(
  "PollVote",
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      unique: true, // 1 vote per user
      field: "user_id",
    },
    optionKey: {
      type: DataTypes.STRING(50),
      allowNull: false,
      field: "option_key", // 'phone' | 'house' | 'car' | 'laptop'
    },
  },
  {
    tableName: "poll_votes",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
  },
);

module.exports = PollVote;
