const express = require("express");
const { Sequelize } = require("sequelize");
const { sequelize } = require('../config/database');
const PollVote = require("./model/PollVote");
const PollArchive = require("./model/PollArchive"); // was missing
const { authenticate } = require("../middlewares/auth.middleware");
const { requireAdmin } = require("../middlewares/requireAdmin");

const router = express.Router();
const ALLOWED_OPTIONS = ["phone", "house", "car", "laptop"];

// GET /api/poll (public)
router.get("/", async (req, res) => {
  try {
    const rows = await PollVote.findAll({
      attributes: [
        "optionKey",
        [Sequelize.fn("COUNT", Sequelize.col("id")), "count"],
      ],
      group: ["optionKey"],
      raw: true,
    });

    const counts = {};
    for (const r of rows) {
      counts[r.optionKey ?? r.option_key] = Number(r.count);
    }

    let myVote = null;
    if (req.user?.id) {
      const existing = await PollVote.findOne({
        where: { userId: req.user.id },
        attributes: ["optionKey"],
      });
      myVote = existing ? existing.optionKey : null;
    }

    const lastArchive = await PollArchive.findOne({
      order: [["closed_at", "DESC"]],
    });

    res.json({ counts, myVote, lastArchive });
  } catch (err) {
    console.error("GET /api/poll error:", err);
    res.status(500).json({ message: "Failed to load poll" });
  }
});

// POST /api/poll/vote (protected)
router.post("/vote", authenticate, async (req, res) => {
  try {
    const { optionKey } = req.body;
    if (!ALLOWED_OPTIONS.includes(optionKey)) {
      return res.status(400).json({ message: "Invalid option" });
    }

    await PollVote.upsert({
      userId: req.user.id,
      optionKey,
    });

    res.json({ success: true, myVote: optionKey });
  } catch (err) {
    console.error("POST /api/poll/vote error:", err);
    res.status(500).json({ message: "Failed to save vote" });
  }
});

// POST /api/poll/close (admin — archive current poll and reset)
router.post("/close", authenticate, requireAdmin, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const rows = await PollVote.findAll({
      attributes: [
        "optionKey",
        [Sequelize.fn("COUNT", Sequelize.col("id")), "count"],
      ],
      group: ["optionKey"],
      raw: true,
      transaction: t,
    });

    if (rows.length === 0) {
      await t.rollback();
      return res.status(400).json({ message: "No votes to archive" });
    }

    const counts = {};
    let totalVotes = 0;
    let winnerOption = rows[0].optionKey ?? rows[0].option_key;
    let maxCount = 0;

    for (const r of rows) {
      const key = r.optionKey ?? r.option_key;
      const c = Number(r.count);
      counts[key] = c;
      totalVotes += c;
      if (c > maxCount) {
        maxCount = c;
        winnerOption = key;
      }
    }

    const archive = await PollArchive.create(
      {
        winnerOption,
        counts,
        totalVotes,
        closedBy: req.user.id,
      },
      { transaction: t }
    );

    await PollVote.destroy({ where: {}, truncate: true, transaction: t });

    await t.commit();
    res.json({ success: true, archive });
  } catch (err) {
    await t.rollback();
    console.error("POST /api/poll/close error:", err);
    res.status(500).json({ message: "Failed to close poll" });
  }
});

module.exports = router;
