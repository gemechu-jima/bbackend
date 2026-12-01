const { Op, Sequelize } = require('sequelize');
const PaymentProof = require('./payment.model');
const GameNumber = require('../numbers/number.model');
const User = require('../users/user.model');
const Game = require('../games/game.model');
const AuditEvent = require('../audit/audit.model');
const { sequelize } = require('../../config/database');
const { detectPaymentProvider } = require('../../utils/paymentDetector');

function normalizeProvider(rawProvider, cleanRef) {
  const detected = detectPaymentProvider(cleanRef);
  const candidate = String(rawProvider || detected || 'CBE')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');

  const allowed = PaymentProof.PROVIDERS || ['CBE', 'TELEBIRR', 'CBE_BIRR', 'AWASH', 'DASHEN', 'OTHER'];
  return allowed.includes(candidate) ? candidate : 'OTHER';
}

function resolveNumberIds(proof) {
  const ids = new Set();
  if (Array.isArray(proof.numberIds)) {
    proof.numberIds.forEach((id) => {
      if (Number(id) > 0) ids.add(Number(id));
    });
  }
  if (Number(proof.numberId) > 0) {
    ids.add(Number(proof.numberId));
  }
  return Array.from(ids);
}

class PaymentService {
  /**
   * Check if a transaction reference number is unique and auto-detect provider
   */
  async checkReference({ reference, provider, userId, gameId, numberId }) {
    if (!reference || typeof reference !== 'string' || !reference.trim()) {
      return {
        isUnique: false,
        detectedProvider: null,
        message: 'Transaction reference is required',
      };
    }

    const cleanRef = reference.trim().toUpperCase();
    const detectedProvider = normalizeProvider(provider, cleanRef);

    const existing = await PaymentProof.findOne({
      where: {
        provider: detectedProvider,
        transactionReference: cleanRef,
      },
      order: [['createdAt', 'DESC']],
    });

    if (!existing) {
      return {
        isUnique: true,
        detectedProvider,
        message: 'Reference number is unique and available.',
      };
    }

    if (existing.status === 'VERIFIED') {
      return {
        isUnique: false,
        detectedProvider,
        message: 'This transaction reference has already been verified and used.',
      };
    }

    if (existing.status === 'UNDER_REVIEW') {
      const targetId = Number(numberId);
      const isSameUser = userId && Number(existing.userId) === Number(userId);
      const isSameGame = gameId && Number(existing.gameId) === Number(gameId);
      const existingIds = resolveNumberIds(existing);
      const isSameNumber = targetId && existingIds.includes(targetId);

      if (isSameUser && isSameNumber) {
        return {
          isUnique: true,
          isPendingForCurrent: true,
          detectedProvider,
          message: 'This reference is already submitted and under review for your reservation.',
        };
      }

      if (isSameUser && isSameGame) {
        return {
          isUnique: true,
          detectedProvider,
          message: 'Valid reference for multi-number checkout.',
        };
      }

      return {
        isUnique: false,
        detectedProvider,
        message: 'This transaction reference is currently under review for another reservation.',
      };
    }

    if (existing.status === 'REJECTED') {
      return {
        isUnique: true,
        detectedProvider,
        message: 'Reference was previously rejected and can be resubmitted with corrected proof.',
      };
    }

    return {
      isUnique: true,
      detectedProvider,
      message: 'Reference number is available.',
    };
  }

  /**
   * Upload / submit payment proof for one or multiple reserved numbers
   */
  async uploadProof({
    reservationId,
    numberId,
    numberIds,
    numbers,
    userId,
    provider,
    paymentMethod,
    transactionReference,
    referenceNumber,
    proofUrl: providedProofUrl,
    file,
  }) {
    const rawIds = [
      ...(Array.isArray(numberIds) ? numberIds : []),
      ...(Array.isArray(numbers) ? numbers : []),
      numberId,
      reservationId,
    ]
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id) && id > 0);

    const targetIds = Array.from(new Set(rawIds));
    if (targetIds.length === 0) {
      const error = new Error('At least one Number ID is required');
      error.status = 400;
      throw error;
    }

    const rawRef = transactionReference || referenceNumber;
    const cleanRef = rawRef ? String(rawRef).trim().toUpperCase() : null;
    if (!cleanRef) {
      const error = new Error('Transaction reference number is required');
      error.status = 400;
      throw error;
    }

    const resolvedProvider = normalizeProvider(provider || paymentMethod, cleanRef);

    // Prefer permanent cloud storage URL (e.g. Cloudinary) if provided; fallback to local disk upload
    let proofUrl = providedProofUrl || null;
    if (!proofUrl && file) {
      const env = require('../../config/env');
      const baseUrl = (env.app.baseUrl || process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
      proofUrl = `${baseUrl}/uploads/${file.filename}`;
    }

    if (!proofUrl) {
      const error = new Error('Payment proof receipt image or URL is required');
      error.status = 400;
      throw error;
    }

    const t = await sequelize.transaction();
    try {
      const lockedNumbers = await GameNumber.findAll({
        where: { id: { [Op.in]: targetIds } },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      if (lockedNumbers.length !== targetIds.length) {
        const error = new Error('One or more selected numbers were not found');
        error.status = 404;
        throw error;
      }

      const targetGameId = lockedNumbers[0].gameId;
      const targetUserId = Number(userId || lockedNumbers[0].userId);

      // Verify all numbers belong to the same game, same player, and are still RESERVED
      for (const num of lockedNumbers) {
        if (Number(num.gameId) !== Number(targetGameId)) {
          const error = new Error('All numbers in a single payment must belong to the same game');
          error.status = 400;
          throw error;
        }
        if (num.status !== 'RESERVED') {
          const error = new Error(`Number #${num.number} is no longer reserved (${num.status})`);
          error.status = 409;
          throw error;
        }
        if (Number(num.userId) !== targetUserId) {
          const error = new Error(`Number #${num.number} is reserved by another player`);
          error.status = 403;
          throw error;
        }
      }

      const game = await Game.findByPk(targetGameId, { transaction: t });
      if (!game) {
        const error = new Error('Game not found');
        error.status = 404;
        throw error;
      }

      // Check if an active proof already protects these numbers
      const existingActiveProof = await PaymentProof.findOne({
        where: {
          gameId: targetGameId,
          userId: targetUserId,
          numberId: { [Op.in]: targetIds },
          status: { [Op.in]: ['UNDER_REVIEW', 'VERIFIED'] },
        },
        transaction: t,
      });

      // If no proof was submitted yet and the hold timer already elapsed, reject late upload
      const now = new Date();
      if (!existingActiveProof) {
        const expiredSlot = lockedNumbers.find(
          (num) => num.expiresAt && new Date(num.expiresAt) <= now
        );
        if (expiredSlot) {
          const error = new Error(
            `Reservation for number #${expiredSlot.number} expired before payment proof was submitted.`
          );
          error.status = 400;
          throw error;
        }
      }

      // Enforce unique (provider, transactionReference)
      const duplicateRef = await PaymentProof.findOne({
        where: {
          provider: resolvedProvider,
          transactionReference: cleanRef,
        },
        transaction: t,
      });

      if (duplicateRef) {
        if (duplicateRef.status === 'REJECTED') {
          // Allow reusing a previously rejected reference by updating the rejected record
          await duplicateRef.destroy({ transaction: t });
        } else {
          const error = new Error(
            `Transaction reference '${cleanRef}' (${resolvedProvider}) has already been used.`
          );
          error.status = 409;
          throw error;
        }
      }

      const unitPrice = Number(game.numberPrice) || 100;
      const computedAmount = Number((unitPrice * targetIds.length).toFixed(2));

      const createdProof = await PaymentProof.create(
        {
          numberId: targetIds[0],
          numberIds: targetIds,
          userId: targetUserId,
          gameId: targetGameId,
          amount: computedAmount,
          provider: resolvedProvider,
          transactionReference: cleanRef,
          proofUrl,
          status: 'UNDER_REVIEW',
        },
        { transaction: t }
      );

      // Freeze expiry on all covered RESERVED numbers until the admin approves or rejects
      await GameNumber.update(
        { expiresAt: null },
        {
          where: {
            id: { [Op.in]: targetIds },
            status: 'RESERVED',
          },
          transaction: t,
        }
      );

      await t.commit();

      try {
        const notificationService = require('../notifications/notification.service');
        const numLabels = lockedNumbers.map((n) => `#${n.number}`).join(', ');
        await notificationService.notifyAdmins({
          title: 'Payment Proof Submitted',
          message: `Payment of ${createdProof.amount} ETB (${createdProof.provider}) submitted for ${numLabels}.`,
          type: 'PAYMENT',
          metadata: {
            paymentId: createdProof.id,
            gameId: targetGameId,
            numberIds: targetIds,
          },
        });
      } catch (e) {
        console.error('Error creating payment notification:', e.message);
      }

      return createdProof;
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }

  /**
   * Submit payment (supports single or multi-number submission)
   */
  async submitPayment(data) {
    return await this.uploadProof(data);
  }

  async getAll() {
    return await PaymentProof.findAll({
      include: [
        { model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'phoneNumber'], required: false },
        { model: Game, as: 'game', attributes: ['id', 'title', 'numberPrice'], required: false },
        { model: GameNumber, as: 'number', attributes: ['id', 'number', 'status'], required: false },
      ],
      order: [['createdAt', 'DESC']],
    });
  }

  async getAllPayments() {
    return await this.getAll();
  }

  async getUserPayments(userId) {
    return await PaymentProof.findAll({
      where: { userId: Number(userId) },
      include: [
        { model: Game, as: 'game', attributes: ['id', 'title', 'numberPrice'], required: false },
        { model: GameNumber, as: 'number', attributes: ['id', 'number', 'status'], required: false },
      ],
      order: [['createdAt', 'DESC']],
    });
  }

async getByReservation(numberId) {
  const id = Number(numberId);
  if (!Number.isInteger(id) || id <= 0) {
    return [];
  }

  const proofs = await PaymentProof.findAll({
    where: {
      [Op.or]: [
        { numberId: id },
        Sequelize.where(
          Sequelize.cast(Sequelize.col('PaymentProof.number_ids'), 'TEXT'),
          { [Op.like]: `%${id}%` }
        ),
      ],
    },
    include: [
      {
        model: User,
        as: 'user',
        attributes: ['id', 'firstName', 'lastName', 'phoneNumber'],
        required: false,
      },
      {
        model: Game,
        as: 'game',
        attributes: ['id', 'title', 'numberPrice'],
        required: false,
      },
    ],
    order: [['createdAt', 'DESC']],
  });

  // Filter strictly in JS so ID "1" does not falsely match ID "12" or "101"
  return proofs.filter((proof) => {
    if (Number(proof.numberId) === id) return true;
    const ids = Array.isArray(proof.numberIds) ? proof.numberIds : [];
    return ids.map((n) => Number(n)).includes(id);
  });
}

  async verify(id, reviewerId = 1) {
    const t = await sequelize.transaction();
    try {
      const proof = await PaymentProof.findByPk(id, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!proof) {
        const error = new Error('Payment proof not found');
        error.status = 404;
        throw error;
      }

      const now = new Date();
      proof.status = 'VERIFIED';
      proof.reviewedBy = reviewerId;
      proof.reviewedAt = now;
      await proof.save({ transaction: t });

   const targetIds = resolveNumberIds(proof);
    const confirmedNumbers = [];

    if (targetIds.length > 0) {
      const numberRows = await GameNumber.findAll({
        where: { id: { [Op.in]: targetIds } },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      for (const num of numberRows) {
        const holderId = num.userId ?? proof.userId;
        if (!holderId) {
          const err = new Error(
            `Cannot confirm number #${num.number}: missing holder userId.`
          );
          err.status = 400;
          throw err;
        }

        await num.update(
          {
            status: 'CONFIRMED',
            userId: holderId,
            confirmedAt: now,
            confirmedById: reviewerId,
            expiresAt: null,
          },
          { transaction: t }
        );

        confirmedNumbers.push(num);
      }
    }

      await t.commit();

      const { broadcastNumberUpdate } = require('../../utils/realtime');
      for (const gNum of confirmedNumbers) {
        broadcastNumberUpdate({
          gameId: proof.gameId,
          numberId: gNum.id,
          number: gNum.number,
          status: 'CONFIRMED',
        });
      }

      try {
        const notificationService = require('../notifications/notification.service');
        const numDisplay =
          confirmedNumbers.length > 0
            ? confirmedNumbers.map((n) => `#${n.number}`).join(', ')
            : `#${proof.numberId}`;
        await notificationService.createNotification({
          userId: proof.userId,
          title: '✅ Payment Confirmed',
          message: `Your payment for ${numDisplay} has been confirmed. You are officially entered into the draw!`,
          type: 'PAYMENT',
          metadata: { numberIds: targetIds, proofId: proof.id },
        });
      } catch (notifErr) {
        console.error('Error sending payment confirm notification:', notifErr.message);
      }

      return proof;
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }

  async verifyPayment(paymentId, status, adminId, reason = null) {
    if (status === 'APPROVED' || status === 'VERIFIED') {
      return await this.verify(paymentId, adminId);
    } else if (status === 'REJECTED') {
      return await this.reject(paymentId, reason, adminId);
    } else {
      const error = new Error(`Unsupported payment status: ${status}`);
      error.status = 400;
      throw error;
    }
  }

  async reject(id, note, reviewerId = 1) {
    const t = await sequelize.transaction();
    try {
      const proof = await PaymentProof.findByPk(id, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!proof) {
        const error = new Error('Payment proof not found');
        error.status = 404;
        throw error;
      }

      proof.status = 'REJECTED';
      proof.reviewNote = note || 'Rejected by administrator';
      proof.reviewedBy = reviewerId;
      proof.reviewedAt = new Date();
      await proof.save({ transaction: t });

      const targetIds = resolveNumberIds(proof);
      let releasedNumbers = [];

      if (targetIds.length > 0) {
        releasedNumbers = await GameNumber.findAll({
          where: { id: { [Op.in]: targetIds }, status: 'RESERVED' },
          transaction: t,
        });

        await GameNumber.update(
          {
            status: 'AVAILABLE',
            userId: null,
            reservedAt: null,
            confirmedAt: null,
            confirmedById: null,
            expiresAt: null,
          },
          {
            where: { id: { [Op.in]: targetIds }, status: 'RESERVED' },
            transaction: t,
          }
        );
      }

      await t.commit();

      const { broadcastNumberUpdate } = require('../../utils/realtime');
      for (const gNum of releasedNumbers) {
        broadcastNumberUpdate({
          gameId: proof.gameId,
          numberId: gNum.id,
          number: gNum.number,
          status: 'AVAILABLE',
        });
      }

      try {
        const notificationService = require('../notifications/notification.service');
        const numDisplay =
          releasedNumbers.length > 0
            ? releasedNumbers.map((n) => `#${n.number}`).join(', ')
            : `#${proof.numberId}`;
        await notificationService.createNotification({
          userId: proof.userId,
          title: '❌ Payment Proof Rejected',
          message: `Your payment for ${numDisplay} was rejected: ${note || 'Invalid payment receipt'}. The number(s) have been released back to available.`,
          type: 'PAYMENT',
          metadata: { numberIds: targetIds, proofId: proof.id },
        });
      } catch (notifErr) {
        console.error('Error sending payment reject notification:', notifErr.message);
      }

      return proof;
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }

  async reportMistake(id, reason, actorId = null) {
    return await AuditEvent.create({
      actorId,
      action: 'PAYMENT_MISTAKE_REPORT',
      reason: reason || 'Mistake reported during payment audit',
      details: { proofId: Number(id) },
    });
  }
}

module.exports = new PaymentService();