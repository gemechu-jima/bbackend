const Game = require('./game.model');
const GameNumber = require('../numbers/number.model');
const Draw = require('../draws/draw.model');
const numberService = require('../numbers/number.service');
const { sequelize } = require('../../config/database');
const crypto = require('crypto');
class GameService {
  async getAll() {
    return await Game.findAll({
      order: [['createdAt', 'DESC']],
    });
  }

  async getById(id) {
    const game = await Game.findByPk(id);
    if (!game) {
      const error = new Error('Game not found');
      error.status = 404;
      throw error;
    }
    return game;
  }

async create(data, creatorId) {
    const t = await sequelize.transaction();
    try {
      const count = Math.max(1, Math.min(1000, Math.round(Number(data.totalNumbers) || 50)));

      const maxPerPlayerRaw = Number(data.maxNumbersPerPlayer);
      const maxNumbersPerPlayer =
        Number.isFinite(maxPerPlayerRaw) && maxPerPlayerRaw >= 1
          ? Math.min(Math.round(maxPerPlayerRaw), count)
          : Math.min(10, count);

      const minConfirmedRaw = Number(data.minConfirmedToDraw);
      const minConfirmedToDraw =
        Number.isFinite(minConfirmedRaw) && minConfirmedRaw >= 1
          ? Math.min(Math.round(minConfirmedRaw), count)
          : Math.min(30, count);

      const numberPrice =
        data.numberPrice !== undefined && data.numberPrice !== ''
          ? Number(data.numberPrice)
          : 100.0;

      if (!Number.isFinite(numberPrice) || numberPrice < 0.01) {
        const err = new Error('Number price must be at least 0.01.');
        err.status = 400;
        throw err;
      }

      const reservationMinutes = Math.max( 1, Math.min(60, Math.round(Number(data.reservationMinutes) || 10)));

      const commissionPercent =data.commissionPercent !== undefined && data.commissionPercent !== ''
          ? Number(data.commissionPercent)
          : 10.0;

      if (!Number.isFinite(commissionPercent) || commissionPercent < 0 || commissionPercent > 100) {
        const err = new Error('Commission percent must be between 0 and 100.');
        err.status = 400;
        throw err;
      }

      const prizeDistribution = normalizePrizeDistribution(data.prizeDistribution);

      const drawAt = data.drawAt ? new Date(data.drawAt) : null;
      if (drawAt && Number.isNaN(drawAt.getTime())) {
        const err = new Error('Invalid drawAt date/time.');
        err.status = 400;
        throw err;
      }

      const autoDraw = Boolean(data.autoDraw);
      if (autoDraw && !drawAt) {
        const err = new Error('drawAt is required when autoDraw is enabled.');
        err.status = 400;
        throw err;
      }

      // Generate provably fair secret seed & public SHA-256 hash
      const drawSeed = crypto.randomBytes(32).toString('hex');
      const seedHash = crypto.createHash('sha256').update(drawSeed).digest('hex');

      const game = await Game.create(
        {
          title: data.title.trim(),
          imageUrl:data.imageUrl ?? "",
          totalNumbers: count,
          status: 'PENDING',
          numberPrice,
          maxNumbersPerPlayer,
          reservationMinutes,
          commissionPercent,
          prizeDistribution,
          minConfirmedToDraw,
          drawAt,
          autoDraw,
          onePrizePerPlayer:data.onePrizePerPlayer !== undefined ? Boolean(data.onePrizePerPlayer) : true,
          seedHash,
          drawSeed,
          createdBy: creatorId || 1,
          
        },
        { transaction: t }
      );

      await numberService.seedNumbersForGame(game.id, count, t, creatorId || null);

      await t.commit();
      // Return via defaultScope so drawSeed is never leaked in API response
      return Game.findByPk(game.id);
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }

  async updateGame(gameId, payload) {
    const game = await Game.findByPk(gameId);
    if (!game) {
      const err = new Error('Game not found.');
      err.status = 404;
      throw err;
    }

    const updates = {};
    const totalNumbers = Number(game.totalNumbers) || 50;

    if (payload.title !== undefined && String(payload.title).trim()) {
      updates.title = String(payload.title).trim();
    }
    if(payload.imageUrl!==undefined){
      updates.imageUrl=payload.imageUrl
    }

    if (payload.numberPrice !== undefined && payload.numberPrice !== '') {
      const price = Number(payload.numberPrice);
      if (!Number.isFinite(price) || price < 0.01) {
        const err = new Error('Number price must be at least 0.01.');
        err.status = 400;
        throw err;
      }
      updates.numberPrice = price;
    }

    if (payload.maxNumbersPerPlayer !== undefined && payload.maxNumbersPerPlayer !== '') {
      const cap = Math.round(Number(payload.maxNumbersPerPlayer));
      if (!Number.isFinite(cap) || cap < 1 || cap > totalNumbers) {
        const err = new Error(`maxNumbersPerPlayer must be between 1 and ${totalNumbers}.`);
        err.status = 400;
        throw err;
      }
      updates.maxNumbersPerPlayer = cap;
    }

    if (payload.reservationMinutes !== undefined && payload.reservationMinutes !== '') {
      const mins = Math.round(Number(payload.reservationMinutes));
      if (!Number.isFinite(mins) || mins < 1 || mins > 60) {
        const err = new Error('reservationMinutes must be between 1 and 60.');
        err.status = 400;
        throw err;
      }
      updates.reservationMinutes = mins;
    }

    if (payload.commissionPercent !== undefined && payload.commissionPercent !== '') {
      const comm = Number(payload.commissionPercent);
      if (!Number.isFinite(comm) || comm < 0 || comm > 100) {
        const err = new Error('commissionPercent must be between 0 and 100.');
        err.status = 400;
        throw err;
      }
      updates.commissionPercent = comm;
    }

    if (payload.prizeDistribution !== undefined) {
      updates.prizeDistribution = normalizePrizeDistribution(payload.prizeDistribution);
    }

    if (payload.minConfirmedToDraw !== undefined && payload.minConfirmedToDraw !== '') {
      const minConf = Math.round(Number(payload.minConfirmedToDraw));
      if (!Number.isFinite(minConf) || minConf < 1 || minConf > totalNumbers) {
        const err = new Error(`minConfirmedToDraw must be between 1 and ${totalNumbers}.`);
        err.status = 400;
        throw err;
      }
      updates.minConfirmedToDraw = minConf;
    }

    if (payload.drawAt !== undefined) {
      if (!payload.drawAt) {
        updates.drawAt = null;
      } else {
        const parsedDate = new Date(payload.drawAt);
        if (Number.isNaN(parsedDate.getTime())) {
          const err = new Error('Invalid drawAt date/time.');
          err.status = 400;
          throw err;
        }
        updates.drawAt = parsedDate;
      }
    }

    if (payload.autoDraw !== undefined) {
      updates.autoDraw = Boolean(payload.autoDraw);
    }

    if (payload.onePrizePerPlayer !== undefined) {
      updates.onePrizePerPlayer = Boolean(payload.onePrizePerPlayer);
    }

    if (payload.salesClosedAt !== undefined) {
      updates.salesClosedAt = payload.salesClosedAt ? new Date(payload.salesClosedAt) : null;
    }

    if (payload.status !== undefined) {
      updates.status = payload.status;
    }

    // Check cross-field rule before saving
    const effectiveAutoDraw = updates.autoDraw !== undefined ? updates.autoDraw : game.autoDraw;
    const effectiveDrawAt = updates.drawAt !== undefined ? updates.drawAt : game.drawAt;
    if (effectiveAutoDraw && !effectiveDrawAt) {
      const err = new Error('drawAt is required when autoDraw is enabled.');
      err.status = 400;
      throw err;
    }

    await game.update(updates);
    return Game.findByPk(game.id);
  }

  async activate(id) {
    const game = await this.getById(id);
    await numberService.seedNumbersForGame(game.id, game.totalNumbers, null, null);
    game.status = 'ACTIVE';
    await game.save();
    return game;
  }

  async close(id) {
    const game = await this.getById(id);
    game.status = 'COMPLETED';
    await game.save();
    return game;
  }

  async cancel(id) {
    const game = await this.getById(id);
    game.status = 'CANCELLED';
    await game.save();
    return game;
  }

  async drawing(id) {
    const game = await this.getById(id);
    game.status = 'DRAWING';
    await game.save();
    return game;
  }
  async pending(id) {
    const game = await this.getById(id);
    game.status = 'PENDING';
    await game.save();
    return game;
  }

  async delete(id) {
    const game = await this.getById(id);
    await game.destroy();
    return { message: 'Game deleted successfully' };
  }
  
async deleteGame(gameId) {
  const numericId = Number(gameId);
  const t = await sequelize.transaction();

  try {
    const game = await Game.findByPk(numericId, { transaction: t });
    if (!game) {
      const err = new Error('Game not found.');
      err.status = 404;
      throw err;
    }

    // Prevent accidental deletion if players already confirmed payments unless forced
    const confirmedCount = await GameNumber.count({
      where: { gameId: numericId, status: 'CONFIRMED' },
      transaction: t,
    });

    if (confirmedCount > 0 && game.status === 'ACTIVE') {
      const err = new Error(
        `Cannot delete an ACTIVE game with ${confirmedCount} confirmed number(s). Cancel or complete it first.`
      );
      err.status = 400;
      throw err;
    }

    // Clean up child numbers and draw records before deleting the game
    await Draw.destroy({ where: { gameId: numericId }, transaction: t });
    await GameNumber.destroy({ where: { gameId: numericId }, transaction: t });
    await game.destroy({ transaction: t });

    await t.commit();
    return true;
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
}

}
function normalizePrizeDistribution(rawDistribution) {
  let dist = rawDistribution;
  if (typeof dist === 'string') {
    try {
      dist = JSON.parse(dist);
    } catch {
      const err = new Error('Invalid prizeDistribution JSON.');
      err.status = 400;
      throw err;
    }
  }

  if (!dist || typeof dist !== 'object' || Array.isArray(dist)) {
    return { first: 50, second: 30, third: 20 };
  }

  const first = Number(dist.first ?? 0);
  const second = Number(dist.second ?? 0);
  const third = Number(dist.third ?? 0);
  const fourth = dist.fourth !== undefined && dist.fourth !== null ? Number(dist.fourth) : 0;

  if ([first, second, third, fourth].some((n) => !Number.isFinite(n) || n < 0)) {
    const err = new Error('Prize distribution percentages must be non-negative numbers.');
    err.status = 400;
    throw err;
  }

  const total = first + second + third + fourth;
  if (Math.abs(total - 100) > 0.01) {
    const err = new Error(`Prize distribution must sum to 100% (currently ${total}%).`);
    err.status = 400;
    throw err;
  }

  const normalized = { first, second, third };
  if (fourth > 0) {
    normalized.fourth = fourth;
  }
  return normalized;
}
module.exports = new GameService();

