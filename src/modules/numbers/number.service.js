const { Op } = require('sequelize');
const GameNumber = require('./number.model');
const Game = require('../games/game.model');
const User = require('../users/user.model');
const PaymentProof = require('../payments/payment.model');
const { sequelize } = require('../../config/database');

function formatNumberItem(item, gameTitle = null) {
  const resolvedGameTitle = gameTitle || (item.game ? item.game.title : `Game #${item.gameId}`);
  const gameNumberPrice = item.game?.numberPrice;
  return {
    id: item.id,
    numberId: item.id,
    number: item.number,
    gameId: item.gameId,
    status: item.status,
    userId: item.userId,
    createdById: item.createdById || null,
    confirmedById: item.confirmedById || null,
    reservedAt: item.reservedAt ? item.reservedAt.toISOString() : null,
    confirmedAt: item.confirmedAt ? item.confirmedAt.toISOString() : null,
    expiresAt: item.expiresAt ? item.expiresAt.toISOString() : null,
    createdAt: item.createdAt ? item.createdAt.toISOString() : new Date().toISOString(),
    updatedAt: item.updatedAt ? item.updatedAt.toISOString() : new Date().toISOString(),
    gameTitle: resolvedGameTitle,
    numberPrice: gameNumberPrice != null ? Number(gameNumberPrice) : null,
    game: item.game ? { id: item.game.id, title: item.game.title, numberPrice: gameNumberPrice != null ? Number(gameNumberPrice) : null } : null,
    user: item.user
      ? {
          id: item.user.id,
          name: `${item.user.firstName || ''} ${item.user.lastName || ''}`.trim(),
          phoneNumber: item.user.phoneNumber,
        }
      : null,
  };
}

class NumberService {
  async getByGame(gameId) {
    const list = await GameNumber.findAll({
      where: { gameId: Number(gameId) },
      include: [
        { model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'phoneNumber'] },
        { model: Game, as: 'game', attributes: ['id', 'title', 'numberPrice'] },
      ],
      order: [['number', 'ASC']],
    });
    return list.map((item) => formatNumberItem(item));
  }

  async getSummary(gameId) {
    const numbers = await GameNumber.findAll({
      where: { gameId: Number(gameId) },
      attributes: ['status'],
      raw: true,
    });

    const available = numbers.filter((n) => n.status === 'AVAILABLE').length;
    const reserved = numbers.filter((n) => n.status === 'RESERVED').length;
    const confirmed = numbers.filter((n) => n.status === 'CONFIRMED').length;

    return {
      total: numbers.length,
      available,
      reserved,
      confirmed,
    };
  }

  async seedNumbersForGame(gameId, totalNumbers, transaction = null, createdById = null) {
    const count = await GameNumber.count({ where: { gameId }, transaction });
    if (count > 0) return;

    const list = [];
    for (let i = 1; i <= totalNumbers; i++) {
      list.push({
        gameId,
        number: i,
        status: 'AVAILABLE',
        userId: null,
        createdById: createdById || null,
        confirmedById: null,
        reservedAt: null,
        confirmedAt: null,
        expiresAt: null,
      });
    }
    await GameNumber.bulkCreate(list, { transaction });
  }

  async reserve({ userId, numberId, gameId, minutes }) {
    const t = await sequelize.transaction();
    try {
      const numericUserId = Number(userId);
      const numericGameId = Number(gameId);

      const game = await Game.findByPk(numericGameId, { transaction: t });
      if (!game) {
        const error = new Error('Game not found');
        error.status = 404;
        throw error;
      }

      if (game.status !== 'ACTIVE') {
        const error = new Error(`Game is not open for reservations (${game.status})`);
        error.status = 400;
        throw error;
      }

      if (game.salesClosedAt) {
        const error = new Error('Ticket sales are closed for this game');
        error.status = 400;
        throw error;
      }

      // Enforce per-player ticket limit (RESERVED + CONFIRMED)
      const maxAllowed = Number(game.maxNumbersPerPlayer) || 10;
      const currentHeldCount = await GameNumber.count({
        where: {
          gameId: numericGameId,
          userId: numericUserId,
          status: { [Op.in]: ['RESERVED', 'CONFIRMED'] },
        },
        transaction: t,
      });

      if (currentHeldCount >= maxAllowed) {
        const error = new Error(
          `Limit reached: you can hold at most ${maxAllowed} number(s) in this game.`
        );
        error.status = 400;
        throw error;
      }

      const gameNumber = await GameNumber.findOne({
        where: { id: Number(numberId), gameId: numericGameId },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      if (!gameNumber) {
        const error = new Error('Lucky number not found in this game');
        error.status = 404;
        throw error;
      }

      if (gameNumber.status !== 'AVAILABLE') {
        const error = new Error(
          `Number #${gameNumber.number} is no longer available (${gameNumber.status})`
        );
        error.status = 409;
        throw error;
      }

      const holdMinutes = Number(minutes) || Number(game.reservationMinutes) || 10;
      const now = new Date();
      const expiresAt = new Date(now.getTime() + holdMinutes * 60 * 1000);

      gameNumber.status = 'RESERVED';
      gameNumber.userId = numericUserId;
      gameNumber.reservedAt = now;
      gameNumber.confirmedAt = null;
      gameNumber.confirmedById = null;
      gameNumber.expiresAt = expiresAt;
      await gameNumber.save({ transaction: t });

      await t.commit();

      const notificationService = require('../notifications/notification.service');
      await notificationService.notifyAdmins({
        title: 'Number Reserved',
        message: `Player #${numericUserId} reserved number #${gameNumber.number}.`,
        type: 'RESERVATION',
        metadata: { gameId: gameNumber.gameId, numberId: gameNumber.id, userId: numericUserId },
      });

      return formatNumberItem(gameNumber, game.title);
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }

  async getByUser(userId) {
    const list = await GameNumber.findAll({
      where: {
        userId: Number(userId),
        status: { [Op.ne]: 'AVAILABLE' },
      },
      include: [
        { model: Game, as: 'game', attributes: ['id', 'title', "numberPrice"] },
        { model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'phoneNumber'] },
      ],
      order: [['updatedAt', 'DESC']],
    });

    return list.map((item) => formatNumberItem(item));
  }

  async getConfirmedByGame(gameId) {
    const list = await GameNumber.findAll({
      where: {
        gameId: Number(gameId),
        status: 'CONFIRMED',
      },
      include: [
        { model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'phoneNumber'] },
        { model: Game, as: 'game', attributes: ['id', 'title', 'numberPrice'] },
      ],
      order: [['number', 'ASC']],
    });

    return list.map((item) => formatNumberItem(item));
  }

  async getReservedByGame(gameId) {
    const list = await GameNumber.findAll({
      where: {
        gameId: Number(gameId),
        userId: { [Op.ne]: null },
      },
      include: [
        { model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'phoneNumber'] },
        { model: Game, as: 'game', attributes: ['id', 'title', 'numberPrice'] },
      ],
      order: [['number', 'ASC']],
    });

    return list.map((item) => formatNumberItem(item));
  }

  async getAllActive() {
    const list = await GameNumber.findAll({
      where: {
        userId: { [Op.ne]: null },
      },
      include: [
        { model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'phoneNumber'] },
        { model: Game, as: 'game', attributes: ['id', 'title', 'numberPrice'] },
      ],
      order: [['updatedAt', 'DESC']],
    });

    return list.map((item) => formatNumberItem(item));
  }

  async syncPendingPaymentProofs(numberId, status, adminId, reviewNote, transaction) {
    const updateData = {
      status,
      reviewedBy: adminId || null,
      reviewedAt: new Date(),
    };
    if (reviewNote) {
      updateData.reviewNote = reviewNote;
    }

    await PaymentProof.update(updateData, {
      where: {
        numberId: Number(numberId),
        status: 'UNDER_REVIEW',
      },
      transaction,
    });
  }

  // async confirm(id, adminId = null) {
  //   const t = await sequelize.transaction();
  //   try {
  //     const gameNumber = await GameNumber.findByPk(id, {
  //       include: [
  //         { model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'phoneNumber'] },
  //         { model: Game, as: 'game', attributes: ['id', 'title', 'numberPrice'] },
  //       ],
  //       transaction: t,
  //       lock: t.LOCK.UPDATE,
  //     });

  //     if (!gameNumber) {
  //       const error = new Error('Number not found');
  //       error.status = 404;
  //       throw error;
  //     }

  //     if (!gameNumber.userId) {
  //       const error = new Error('Cannot confirm an unassigned number');
  //       error.status = 400;
  //       throw error;
  //     }

  //     gameNumber.status = 'CONFIRMED';
  //     gameNumber.confirmedAt = new Date();
  //     gameNumber.confirmedById = adminId || gameNumber.confirmedById;
  //     gameNumber.expiresAt = null;
  //     await gameNumber.save({ transaction: t });

  //     await this.syncPendingPaymentProofs(gameNumber.id, 'VERIFIED', adminId, null, t);

  //     await t.commit();
  //     return formatNumberItem(gameNumber);
  //   } catch (err) {
  //     await t.rollback();
  //     throw err;
  //   }
  // }
  async confirm(numberId, adminId) {
  return sequelize.transaction(async (t) => {
    // 1. Lock ONLY the GameNumber row (no `include` here!)
    const slot = await GameNumber.findByPk(numberId, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (!slot) {
      const err = new Error('Number not found');
      err.status = 404;
      throw err;
    }

    if (slot.status === 'CONFIRMED') {
      return slot;
    }

    if (slot.status !== 'RESERVED' || !slot.userId) {
      const err = new Error('Only a RESERVED number with a holder can be confirmed');
      err.status = 400;
      throw err;
    }

    // 2. Update to CONFIRMED and clear expiresAt
    await slot.update(
      {
        status: 'CONFIRMED',
        confirmedById: adminId ?? null,
        confirmedAt: new Date(),
        expiresAt: null,
      },
      { transaction: t }
    );

    // 3. Optionally reload with Game / User associations AFTER locking/updating
    return GameNumber.findByPk(slot.id, {
      include: [
        { model: Game, as: 'game' },
        { model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'phoneNumber'] },
      ],
      transaction: t,
    });
  });
}

  async cancel(id, adminId = null) {
    const t = await sequelize.transaction();
    try {
      const gameNumber = await GameNumber.findByPk(id, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      if (!gameNumber) {
        const error = new Error('Number not found');
        error.status = 404;
        throw error;
      }

      gameNumber.status = 'AVAILABLE';
      gameNumber.userId = null;
      gameNumber.reservedAt = null;
      gameNumber.confirmedAt = null;
      gameNumber.confirmedById = null;
      gameNumber.expiresAt = null;
      await gameNumber.save({ transaction: t });

      await this.syncPendingPaymentProofs(
        gameNumber.id,
        'REJECTED',
        adminId,
        'Reservation cancelled / rejected by administrator',
        t
      );

      await t.commit();
      return formatNumberItem(gameNumber);
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }

  async restore(id) {
    const gameNumber = await GameNumber.findByPk(id, {
      include: [
        { model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'phoneNumber'] },
        { model: Game, as: 'game', attributes: ['id', 'title', 'numberPrice'] },
      ],
    });

    if (!gameNumber) {
      const error = new Error('Number not found');
      error.status = 404;
      throw error;
    }

    if (!gameNumber.userId) {
      const error = new Error('Cannot restore a number with no holder');
      error.status = 400;
      throw error;
    }

    const holdMinutes = Number(gameNumber.game?.reservationMinutes) || 10;
    const now = new Date();

    gameNumber.status = 'RESERVED';
    gameNumber.reservedAt = now;
    gameNumber.confirmedAt = null;
    gameNumber.confirmedById = null;
    gameNumber.expiresAt = new Date(now.getTime() + holdMinutes * 60 * 1000);
    await gameNumber.save();

    return formatNumberItem(gameNumber);
  }
async assignNumbersToUsers({ userId, numberIds, gameId, minutes, adminId }) {
  const t = await sequelize.transaction();
  try {
    const numericUserId = Number(userId);
    const numericGameId = Number(gameId);
    const numericAdminId = Number(adminId);
    const uniqueNumberIds = [
      ...new Set((Array.isArray(numberIds) ? numberIds : []).map(Number)),
    ];

    if (!numericUserId || !numericGameId || uniqueNumberIds.length === 0) {
      const error = new Error(
        'gameId, userId, and a non-empty numberIds array are required.'
      );
      error.status = 400;
      throw error;
    }

    const game = await Game.findByPk(numericGameId, { transaction: t });
    if (!game) {
      const error = new Error('Game not found');
      error.status = 404;
      throw error;
    }

    if (game.status !== 'ACTIVE') {
      const error = new Error(
        `Game is not open for reservations (${game.status})`
      );
      error.status = 400;
      throw error;
    }

    if (game.salesClosedAt) {
      const error = new Error('Ticket sales are closed for this game');
      error.status = 400;
      throw error;
    }
  
    // Enforce per-player ticket limit (RESERVED + CONFIRMED)
    const maxAllowed = Number(game.maxNumbersPerPlayer);
    const currentHeldCount = await GameNumber.count({
      where: {
        gameId: numericGameId,
        userId: numericUserId,
        status: { [Op.in]: ['RESERVED', 'CONFIRMED'] },
      },
      transaction: t,
    });

    if (currentHeldCount + uniqueNumberIds.length > maxAllowed) {
      const error = new Error(
        `Limit reached: player can hold at most ${maxAllowed} number(s) in this game (currently holding ${currentHeldCount}).`
      );
      error.status = 400;
      throw error;
    }

    const gameNumbers = await GameNumber.findAll({
      where: { id: { [Op.in]: uniqueNumberIds }, gameId: numericGameId },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (gameNumbers.length !== uniqueNumberIds.length) {
      const error = new Error('One or more lucky numbers not found in this game');
      error.status = 404;
      throw error;
    }

    const unavailable = gameNumbers.filter((n) => n.status !== 'AVAILABLE');
    if (unavailable.length > 0) {
      const error = new Error(
        `Number(s) no longer available: ${unavailable
          .map((n) => `#${n.number} (${n.status})`)
          .join(', ')}`
      );
      error.status = 409;
      throw error;
    }

    const holdMinutes =Number(minutes) || Number(game.reservationMinutes);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + holdMinutes * 60 * 1000);

    for (const gameNumber of gameNumbers) {
      gameNumber.status = 'RESERVED';
      gameNumber.userId = numericUserId;
      gameNumber.reservedAt = now;
      gameNumber.confirmedAt = null;
      gameNumber.confirmedById = null;
      gameNumber.expiresAt = expiresAt;
      await gameNumber.save({ transaction: t });
    }

    await t.commit();

    const assignedNumbers = gameNumbers.map((n) => n.number);
    const notificationService = require('../notifications/notification.service');
    await notificationService.notifyAdmins({
      title: 'Numbers Reserved by Admin',
      message: `Admin #${numericAdminId} reserved number(s) ${assignedNumbers
        .map((n) => `#${n}`)
        .join(', ')} for Player #${numericUserId}.`,
      type: 'RESERVATION',
      metadata: {
        gameId: numericGameId,
        numberIds: uniqueNumberIds,
        userId: numericUserId,
        adminId: numericAdminId,
      },
    });

    return {
      message: `Reserved ${assignedNumbers.map((n) => `#${n}`).join(', ')} for Player #${numericUserId}.`,
      numbers: gameNumbers.map((n) => formatNumberItem(n, game.title)),
    };
  } catch (err) {
    await t.rollback();
    throw err;
  }
}



}

module.exports = new NumberService();