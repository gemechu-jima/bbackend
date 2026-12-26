const crypto = require("crypto");
const Draw = require("./draw.model");
const Game = require("../games/game.model");
const User = require("../users/user.model");
const GameNumber = require("../numbers/number.model");
const Notification = require("../notifications/notification.model");
const { sequelize } = require("../../config/database");

/**
 * Deterministic Fisher-Yates shuffle seeded with HMAC-SHA256(seed, context)
 * so anyone can reproduce and verify the exact draw order after seedRevealed is published.
 */
function seededShuffle(items, seed, context) {
  const arr = [...items];
  let counter = 0;

  const nextUint32 = () => {
    const hmac = crypto
      .createHmac("sha256", String(seed))
      .update(`${context}:${counter++}`)
      .digest();
    return hmac.readUInt32BE(0);
  };

  for (let i = arr.length - 1; i > 0; i--) {
    const j = nextUint32() % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

class DrawService {
  async drawNow(gameId, adminId = 1) {
    const numericGameId = Number(gameId);
    const t = await sequelize.transaction();

    let committedData;

    try {
      // Load withSeed scope so server can read drawSeed for provably-fair shuffle
      const game = await Game.scope("withSeed").findByPk(numericGameId, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      if (!game) {
        const error = new Error("Game not found");
        error.status = 404;
        throw error;
      }

      if (game.status !== "ACTIVE" && game.status !== "DRAWING") {
        const error = new Error(
          `Game is currently ${game.status} and cannot be drawn.`,
        );
        error.status = 400;
        throw error;
      }

      const existingCompletedDraw = await Draw.findOne({
        where: { gameId: numericGameId, status: "COMPLETED" },
        transaction: t,
      });
      if (existingCompletedDraw) {
        const error = new Error("This game already has a completed draw.");
        error.status = 409;
        throw error;
      }

      const confirmedNumbers = await GameNumber.findAll({
        where: { gameId: numericGameId, status: "CONFIRMED" },
        include: [
          {
            model: User,
            as: "user",
            attributes: ["id", "firstName", "lastName", "phoneNumber"],
          },
        ],
        order: [["number", "ASC"]],
        transaction: t,
      });

      const confirmedCount = confirmedNumbers.length;
      const minRequired = Number(game.minConfirmedToDraw) || 1;

      if (confirmedCount < minRequired) {
        const error = new Error(
          `Cannot draw yet: ${confirmedCount} confirmed number(s), minimum ${minRequired} required.`,
        );
        error.status = 400;
        throw error;
      }

      // Ensure drawSeed and seedHash exist (fallback if created before provably-fair upgrade)
      const drawSeed = game.drawSeed || crypto.randomBytes(32).toString("hex");
      const seedHash =
        game.seedHash ||
        crypto.createHash("sha256").update(drawSeed).digest("hex");

      // Financial snapshot: totalSales -> commissionAmount -> prizePool
      const ticketPrice = Number(game.numberPrice) || 0;
      const commissionPercent = Number(game.commissionPercent) || 0;
      const totalSales = Number((confirmedCount * ticketPrice).toFixed(2));
      const commissionAmount = Number(
        ((totalSales * commissionPercent) / 100).toFixed(2),
      );
      const prizePool = Number((totalSales - commissionAmount).toFixed(2));

      const rawShares =
        typeof game.prizeDistribution === "string"
          ? JSON.parse(game.prizeDistribution)
          : game.prizeDistribution || { first: 50, second: 30, third: 20 };

      const prizeTiers = [];
      if (Number(rawShares.first) > 0)
        prizeTiers.push({
          place: 1,
          name: "1st Place",
          pct: Number(rawShares.first),
        });
      if (Number(rawShares.second) > 0)
        prizeTiers.push({
          place: 2,
          name: "2nd Place",
          pct: Number(rawShares.second),
        });
      if (Number(rawShares.third) > 0)
        prizeTiers.push({
          place: 3,
          name: "3rd Place",
          pct: Number(rawShares.third),
        });
      if (Number(rawShares.fourth) > 0)
        prizeTiers.push({
          place: 4,
          name: "4th Place",
          pct: Number(rawShares.fourth),
        });

      if (prizeTiers.length === 0) {
        prizeTiers.push(
          { place: 1, name: "1st Place", pct: 50 },
          { place: 2, name: "2nd Place", pct: 30 },
          { place: 3, name: "3rd Place", pct: 20 },
        );
      }

      // Deterministic shuffle using drawSeed + canonical list of confirmed numbers
      const canonicalContext = `game:${numericGameId}:numbers:${confirmedNumbers
        .map((n) => n.number)
        .join(",")}`;
      const shuffled = seededShuffle(
        confirmedNumbers,
        drawSeed,
        canonicalContext,
      );

      const onePrizePerPlayer = Boolean(game.onePrizePerPlayer);
      const winningUserIds = new Set();
      const winners = [];

      for (const tier of prizeTiers) {
        const candidate = shuffled.find((item) => {
          if (winners.some((w) => w.numberId === item.id)) return false;
          if (
            onePrizePerPlayer &&
            item.userId &&
            winningUserIds.has(Number(item.userId))
          ) {
            return false;
          }
          return true;
        });

        if (!candidate) break;

        if (candidate.userId) {
          winningUserIds.add(Number(candidate.userId));
        }

        const prizeAmount = Number(((prizePool * tier.pct) / 100).toFixed(2));
        const displayName = candidate.user
          ? `${candidate.user.firstName || ""} ${
              candidate.user.lastName
                ? candidate.user.lastName.charAt(0) + "."
                : ""
            }`.trim()
          : `Player #${candidate.userId}`;

        winners.push({
          place: tier.place,
          tierName: tier.name,
          pct: tier.pct,
          numberId: candidate.id,
          number: candidate.number,
          userId: candidate.userId,
          displayName,
          prizeAmount,
        });
      }

      const draw = await Draw.create(
        {
          gameId: numericGameId,
          status: "COMPLETED",
          winners,
          confirmedCount,
          totalSales,
          commissionAmount,
          prizePool,
          seedHash,
          seedRevealed: drawSeed,
          drawnBy: adminId,
        },
        { transaction: t },
      );

      const now = new Date();
      game.status = "COMPLETED";
      if (!game.salesClosedAt) {
        game.salesClosedAt = now;
      }
      game.seedHash = seedHash;
      game.drawSeed = drawSeed;
      await game.save({ transaction: t });

      await t.commit();

      committedData = {
        id: draw.id,
        gameId: draw.gameId,
        gameTitle: game.title,
        status: draw.status,
        winners,
        confirmedCount,
        totalSales,
        commissionAmount,
        prizePool,
        seedHash,
        seedRevealed: drawSeed,
        createdAt: draw.createdAt
          ? new Date(draw.createdAt).toISOString()
          : now.toISOString(),
      };
    } catch (err) {
      if (!t.finished) {
        await t.rollback();
      }
      throw err;
    }
    try {
      const { getIO } = require("../../config/socket");
      const io = getIO();
      if (io) {
        const room = `game:${committedData.gameId}`;
        const roomSize = io.sockets.adapter.rooms.get(room)?.size || 0;
        console.log(`[Socket.IO] Emitting draw:live to ${room} (clients: ${roomSize})`);
        io.to(room).emit("draw:live", committedData);
      }
      const { broadcast } = require("../../utils/realtime");
      broadcast("DRAW_LIVE", committedData);
    } catch (socketErr) {
      console.error("Error broadcasting live draw:", socketErr.message);
    }
    // Post-commit notifications (never triggers transaction rollback)
    try {
      const notificationService = require("../notifications/notification.service");
      for (const w of committedData.winners) {
        if (w.userId) {
          await notificationService.createNotification({
            userId: w.userId,
            title: `🎉 Congratulations! You Won ${w.tierName || `#${w.place}`}!`,
            message: `Your lucky number #${w.number} won ${w.tierName || `#${w.place}`} in "${committedData.gameTitle}"! Prize: ${w.prizeAmount} ETB  of prize pool.`,
            type: "WIN",
            metadata: {
              drawId: committedData.id,
              gameId: committedData.gameId,
              number: w.number,
              place: w.place,
              prizeAmount: w.prizeAmount,
            },
          });
        }
      }

      await notificationService.sendAnnouncement({
        title: "🎉 Lucky Draw Winner Announced!",
        message: `The draw for "${committedData.gameTitle}" is complete. Check the winning numbers now!`,
        audience: "GAME",
        gameId: committedData.gameId,
      });
    } catch (notifErr) {
      console.error("Error sending win notifications:", notifErr.message);
    }

    return committedData;
  }

  async voidDraw(drawId, adminId, reason) {
    const t = await sequelize.transaction();
    try {
      const draw = await Draw.findByPk(Number(drawId), {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!draw || draw.status !== "COMPLETED") {
        const error = new Error("Completed draw not found.");
        error.status = 404;
        throw error;
      }

      draw.status = "VOID";
      draw.voidReason = reason || "Voided by administrator";
      draw.voidedBy = adminId;
      draw.voidedAt = new Date();
      await draw.save({ transaction: t });

      // Generate a fresh seed for the replacement draw and reopen the game
      const nextSeed = crypto.randomBytes(32).toString("hex");
      const nextHash = crypto
        .createHash("sha256")
        .update(nextSeed)
        .digest("hex");

      await Game.update(
        {
          status: "ACTIVE",
          drawSeed: nextSeed,
          seedHash: nextHash,
        },
        { where: { id: draw.gameId }, transaction: t },
      );

      await t.commit();

      try {
        const { getIO } = require("../../config/socket");
        const io = getIO();
        if (io) {
          io.to(`game:${draw.gameId}`).emit("draw:void", {
            drawId: draw.id,
            gameId: draw.gameId,
            voidReason: draw.voidReason,
          });
        }
        const { broadcast } = require("../../utils/realtime");
        broadcast("DRAW_VOID", {
          drawId: draw.id,
          gameId: draw.gameId,
          voidReason: draw.voidReason,
        });
      } catch (socketErr) {
        console.error("Error broadcasting void draw:", socketErr.message);
      }

      return draw;
    } catch (err) {
      if (!t.finished) await t.rollback();
      throw err;
    }
  }

  async getResults(gameId) {
    const results = await Draw.findAll({
      where: { gameId: Number(gameId) },
      order: [["createdAt", "DESC"]],
    });

    return results.map((r) => ({
      id: r.id,
      gameId: r.gameId,
      status: r.status,
      winners: r.winners,
      confirmedCount: r.confirmedCount,
      totalSales: Number(r.totalSales),
      commissionAmount: Number(r.commissionAmount),
      prizePool: Number(r.prizePool),
      seedHash: r.seedHash,
      seedRevealed: r.seedRevealed,
      voidReason: r.voidReason || null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async getDrawHistory() {
    const results = await Draw.findAll({
      include: [
        {
          model: Game,
          as: "game",
          attributes: [
            "id",
            "title",
            "totalNumbers",
            "numberPrice",
            "prizeDistribution",
            "status",
          ],
        },
      ],
      order: [["createdAt", "DESC"]],
    });

    const userIds = [
      ...new Set(
        results.flatMap((r) =>
          (r.winners || []).map((w) => Number(w.userId)).filter(Boolean),
        ),
      ),
    ];

    const users =
      userIds.length > 0
        ? await User.findAll({
            where: { id: userIds },
            attributes: ["id", "phoneNumber"],
          })
        : [];

    const phoneMap = new Map(
      users.map((u) => [Number(u.id), u.phoneNumber]),
    );

    return results.map((r) => {
      const winners = (r.winners || []).map((w) => ({
        ...w,
        phoneNumber: phoneMap.get(Number(w.userId)) || null,
      }));
      const totalPrize =
        Number(r.prizePool) ||
        winners.reduce((sum, w) => sum + (Number(w.prizeAmount) || 0), 0);
      return {
        id: r.id,
        gameId: r.gameId,
        gameTitle: r.game ? r.game.title : `Game #${r.gameId}`,
        gameTotalNumbers: r.game ? r.game.totalNumbers : null,
        numberPrice: r.game ? r.game.numberPrice : null,
        status: r.status,
        winners,
        confirmedCount: r.confirmedCount,
        totalSales: Number(r.totalSales),
        commissionAmount: Number(r.commissionAmount),
        prizePool: totalPrize,
        seedHash: r.seedHash,
        seedRevealed: r.seedRevealed,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  async resetGame(gameId) {
    const numericGameId = Number(gameId);
    const t = await sequelize.transaction();

    try {
      const winNotifications = await Notification.findAll({
        where: { type: "WIN" },
        transaction: t,
      });

      const idsToDelete = winNotifications
        .filter((n) => {
          const meta =
            typeof n.metadata === "string"
              ? JSON.parse(n.metadata)
              : n.metadata;
          return Number(meta?.gameId) === numericGameId;
        })
        .map((n) => n.id);

      if (idsToDelete.length > 0) {
        await Notification.destroy({
          where: { id: idsToDelete },
          transaction: t,
        });
      }

      await Draw.destroy({
        where: { gameId: numericGameId },
        transaction: t,
      });

      const nextSeed = crypto.randomBytes(32).toString("hex");
      const nextHash = crypto
        .createHash("sha256")
        .update(nextSeed)
        .digest("hex");

      await Game.update(
        {
          status: "ACTIVE",
          salesClosedAt: null,
          drawSeed: nextSeed,
          seedHash: nextHash,
        },
        { where: { id: numericGameId }, transaction: t },
      );

      await t.commit();

      try {
        const { getIO } = require("../../config/socket");
        const io = getIO();
        if (io) {
          io.to(`game:${numericGameId}`).emit("draw:reset", {
            gameId: numericGameId,
          });
        }
        const { broadcast } = require("../../utils/realtime");
        broadcast("DRAW_RESET", { gameId: numericGameId });
      } catch (socketErr) {
        console.error("Error broadcasting draw reset:", socketErr.message);
      }

      return {
        message: "Game draw and win notifications reset successfully.",
        deletedNotifications: idsToDelete.length,
      };
    } catch (err) {
      if (!t.finished) await t.rollback();
      throw err;
    }
  }
}

module.exports = new DrawService();
