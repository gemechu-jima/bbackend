const { Op, Sequelize } = require("sequelize");
const PaymentProof = require("./payment.model");
const GameNumber = require("../numbers/number.model");
const User = require("../users/user.model");
const Game = require("../games/game.model");
const AuditEvent = require("../audit/audit.model");
const { sequelize } = require("../../config/database");
const { detectPaymentProvider } = require("../../utils/paymentDetector");
const { sendSms } = require("../../utils/smsService");

function normalizeProvider(rawProvider, cleanRef) {
  const detected = detectPaymentProvider(cleanRef);
  const candidate = String(rawProvider || detected || "CBE")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "_");

  const allowed = PaymentProof.PROVIDERS || [
    "CBE",
    "TELEBIRR",
    "CBE_BIRR",
    "AWASH",
    "DASHEN",
    "OTHER",
  ];
  return allowed.includes(candidate) ? candidate : "OTHER";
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
    if (!reference || typeof reference !== "string" || !reference.trim()) {
      return {
        isUnique: false,
        detectedProvider: null,
        message: "Transaction reference is required",
      };
    }

    const cleanRef = reference.trim().toUpperCase();
    const detectedProvider = normalizeProvider(provider, cleanRef);

    const existing = await PaymentProof.findOne({
      where: {
        provider: detectedProvider,
        transactionReference: cleanRef,
      },
      order: [["createdAt", "DESC"]],
    });

    if (!existing) {
      return {
        isUnique: true,
        detectedProvider,
        message: "Reference number is unique and available.",
      };
    }

    if (existing.status === "VERIFIED") {
      return {
        isUnique: false,
        detectedProvider,
        message:
          "This transaction reference has already been verified and used.",
      };
    }

    if (existing.status === "UNDER_REVIEW") {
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
          message:
            "This reference is already submitted and under review for your reservation.",
        };
      }

      if (isSameUser && isSameGame) {
        return {
          isUnique: true,
          detectedProvider,
          message: "Valid reference for multi-number checkout.",
        };
      }

      return {
        isUnique: false,
        detectedProvider,
        message:
          "This transaction reference is currently under review for another reservation.",
      };
    }

    if (existing.status === "REJECTED") {
      return {
        isUnique: true,
        detectedProvider,
        message:
          "Reference was previously rejected and can be resubmitted with corrected proof.",
      };
    }

    return {
      isUnique: true,
      detectedProvider,
      message: "Reference number is available.",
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
  proofUrl: providedProofUrl,
  gameId,
  file,
}) {
  // 1. Validate required Game ID
  const parsedGameId = Number(gameId);
  if (!Number.isInteger(parsedGameId) || parsedGameId <= 0) {
    const error = new Error('A valid Game ID is required');
    error.status = 400;
    throw error;
  }

  // 2. Replace the old rawIds/explicitIds block right here:
  const rawIds =
    Array.isArray(numberIds) && numberIds.length > 0
      ? numberIds
      : numberId !== undefined && numberId !== null
        ? [numberId]
        : [reservationId];

  const targetIds = Array.from(
    new Set(
      rawIds
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  );

  const targetNumbers = Array.from(
    new Set(
      (Array.isArray(numbers) ? numbers : [])
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0)
    )
  );

  if (targetIds.length === 0 && targetNumbers.length === 0) {
    const error = new Error('At least one Number ID is required');
    error.status = 400;
    throw error;
  }

    // 3. Validate transaction reference, provider, and proof URL
    const rawRef = transactionReference ;
    const cleanRef = rawRef ? String(rawRef).trim().toUpperCase() : null;
 

    const resolvedProvider = normalizeProvider(
      provider || paymentMethod,
      cleanRef,
    );
    const proofUrl = providedProofUrl || null;

    if (!proofUrl) {
      const error = new Error("Payment proof receipt image or URL is required");
      error.status = 400;
      throw error;
    }

    // 4. Lock numbers and create payment proof inside a transaction
    const t = await sequelize.transaction();
    try {
      let lockedNumbers = [];

    if (targetIds.length > 0) {
      // 1. Match by primary key `id`
      const byId = await GameNumber.findAll({
        where: {
          id: { [Op.in]: targetIds },
          gameId: parsedGameId,
        },
        include: [
          {
            model: Game,
            as: "game",
            attributes: ["id", "title", "numberPrice"],
            required: true,
          },
        ],
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      const matchedIds = new Set(byId.map((n) => Number(n.id)));
      const matchedTicketNumbers = new Set(byId.map((n) => Number(n.number)));

      // Filter out any values in targetIds that are already matched by `id` OR are the `number` of an already-matched row (e.g. [1032, 5] where id=1032 has number=5)
      const remainingIds = targetIds.filter(
        (val) => !matchedIds.has(val) && !matchedTicketNumbers.has(val)
      );

      if (remainingIds.length > 0) {
        // 2. Try matching any genuinely remaining values by ticket `number`
        const byNumber = await GameNumber.findAll({
          where: {
            gameId: parsedGameId,
            number: { [Op.in]: remainingIds },
          },
          include: [
            {
              model: Game,
              as: "game",
              attributes: ["id", "title", "numberPrice"],
              required: true,
            },
          ],
          transaction: t,
          lock: t.LOCK.UPDATE,
        });

        // Deduplicate by primary key `id`
        const combinedMap = new Map();
        for (const row of [...byId, ...byNumber]) {
          combinedMap.set(Number(row.id), row);
        }
        lockedNumbers = Array.from(combinedMap.values());

        // Verify every remaining value matched a ticket number
        const foundRemainingNums = new Set(byNumber.map((n) => Number(n.number)));
        const stillMissing = remainingIds.filter((val) => !foundRemainingNums.has(val));

        if (stillMissing.length > 0) {
          const error = new Error(
            `One or more selected numbers were not found: ${stillMissing.join(', ')}`
          );
          error.status = 404;
          throw error;
        }
      } else {
        lockedNumbers = byId;
      }
    } else {
      lockedNumbers = await GameNumber.findAll({
        where: {
          gameId: parsedGameId,
          number: { [Op.in]: targetNumbers },
        },
        include: [
          {
            model: Game,
            as: "game",
            attributes: ["id", "title", "numberPrice"],
            required: true,
          },
        ],
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      if (lockedNumbers.length !== targetNumbers.length) {
        const error = new Error('One or more selected numbers were not found');
        error.status = 404;
        throw error;
      }
    }

      const resolvedIds = lockedNumbers.map((n) => n.id);
      const targetUserId = Number(userId || lockedNumbers[0].userId);

      // 5. Verify all numbers are RESERVED by this player
      for (const num of lockedNumbers) {
        if (num.status !== "RESERVED") {
          const error = new Error(
            `Number #${num.number} (id=${num.id}, game=${num.gameId}) is no longer reserved (${num.status})`,
          );
          error.status = 409;
          throw error;
        }
        if (Number(num.userId) !== targetUserId) {
          const error = new Error(
            `Number #${num.number} is reserved by another player`,
          );
          error.status = 403;
          throw error;
        }
      }

      // 6. Check expiration if no active proof already covers these numbers
      const existingActiveProof = await PaymentProof.findOne({
        where: {
          userId: targetUserId,
          numberId: { [Op.in]: resolvedIds },
          status: { [Op.in]: ["UNDER_REVIEW", "VERIFIED"] },
        },
        transaction: t,
      });

      const now = new Date();
      if (!existingActiveProof) {
        const expiredSlot = lockedNumbers.find(
          (num) => num.expiresAt && new Date(num.expiresAt) <= now,
        );
        if (expiredSlot) {
          const error = new Error(
            `Reservation for number #${expiredSlot.number} expired before payment proof was submitted.`,
          );
          error.status = 400;
          throw error;
        }
      }

      // 7. Enforce unique (provider, transactionReference), allowing reuse if previously REJECTED
    if (cleanRef) {
      const duplicateRef = await PaymentProof.findOne({
        where: {
          provider: resolvedProvider,
          transactionReference: cleanRef,
        },
        transaction: t,
      });

      if (duplicateRef) {
        if (duplicateRef.status === "REJECTED") {
          await duplicateRef.destroy({ transaction: t });
        } else {
          const error = new Error(
            `Transaction reference '${cleanRef}' (${resolvedProvider}) has already been used.`,
          );
          error.status = 409;
          throw error;
        }
      }
    }


      // 8. Calculate total amount, create proof record, and freeze reservation expiry
      const computedAmount = Number(
        lockedNumbers
          .map((n) => Number(n.game?.numberPrice || 0))
          .reduce((sum, price) => sum + price, 0)
          .toFixed(2),
      );

      const createdProof = await PaymentProof.create(
        {
          numberId: resolvedIds[0],
          numberIds: resolvedIds,
          userId: targetUserId,
          gameId: parsedGameId,
          amount: computedAmount,
          provider: resolvedProvider,
          transactionReference: cleanRef || null,
          proofUrl,
          status: "UNDER_REVIEW",
        },
        { transaction: t },
      );

      await GameNumber.update(
        { expiresAt: null },
        {
          where: {
            id: { [Op.in]: resolvedIds },
            gameId: parsedGameId,
            status: "RESERVED",
          },
          transaction: t,
        },
      );

      await t.commit();
      // 9 sms notication admin 
                await sendSms(
            "+251930851744",
            `new payment proof submitted please check and approvide this payment proof ${computedAmount},`,
          );
      // 10. Notify admins asynchronously after commit
      try {
        const notificationService = require("../notifications/notification.service");
        const numLabels = lockedNumbers.map((n) => `#${n.number}`).join(", ");
        await notificationService.notifyAdmins({
          title: "Payment Proof Submitted",
          message: `Payment of ${createdProof.amount} ETB (${createdProof.provider}) submitted for ${numLabels}.`,
          type: "PAYMENT",
          metadata: {
            paymentId: createdProof.id,
            numberIds: resolvedIds,
          },
        });
      } catch (e) {
        console.error("Error creating payment notification:", e.message);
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
    const proofs = await PaymentProof.findAll({
      include: [
        {
          model: User,
          as: "user",
          attributes: ["id", "firstName", "lastName", "phoneNumber"],
          required: false,
        },
        {
          model: Game,
          as: "game",
          attributes: ["id", "title", "numberPrice"],
          required: false,
        },
        {
          model: GameNumber,
          as: "number",
          attributes: ["id", "number", "status"],
          required: false,
        },
      ],
      order: [["createdAt", "DESC"]],
    });

    // Resolve numberIds (GameNumber IDs) to actual ticket numbers for UI display
    const allNumberIds = new Set();
    proofs.forEach((p) => {
      if (Array.isArray(p.numberIds)) {
        p.numberIds.forEach((id) => allNumberIds.add(Number(id)));
      }
    });

    const numberMap = new Map();
    if (allNumberIds.size > 0) {
      const gameNumbers = await GameNumber.findAll({
        where: { id: { [Op.in]: [...allNumberIds] } },
        attributes: ["id", "number"],
      });
      gameNumbers.forEach((gn) => numberMap.set(gn.id, gn.number));
    }

    return proofs.map((p) => {
      const plain = p.get ? p.get({ plain: true }) : p;
      if (Array.isArray(plain.numberIds) && plain.numberIds.length > 0) {
        plain.ticketNumbers = plain.numberIds.map(
          (id) => numberMap.get(Number(id)) || id,
        );
      } else if (plain.number?.number != null) {
        plain.ticketNumbers = [plain.number.number];
      } else if (plain.numberId != null) {
        plain.ticketNumbers = [numberMap.get(Number(plain.numberId)) || plain.numberId];
      } else {
        plain.ticketNumbers = [];
      }
      return plain;
    });
  }

  async getAllPayments() {
    return await this.getAll();
  }

  async getUserPayments(userId) {
    return await PaymentProof.findAll({
      where: { userId: Number(userId) },
      include: [
        {
          model: Game,
          as: "game",
          attributes: ["id", "title", "numberPrice"],
          required: false,
        },
        {
          model: GameNumber,
          as: "number",
          attributes: ["id", "number", "status"],
          required: false,
        },
      ],
      order: [["createdAt", "DESC"]],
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
            Sequelize.cast(Sequelize.col("PaymentProof.number_ids"), "TEXT"),
            { [Op.like]: `%${id}%` },
          ),
        ],
      },
      include: [
        {
          model: User,
          as: "user",
          attributes: ["id", "firstName", "lastName", "phoneNumber"],
          required: false,
        },
        {
          model: Game,
          as: "game",
          attributes: ["id", "title", "numberPrice"],
          required: false,
        },
      ],
      order: [["createdAt", "DESC"]],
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
        const error = new Error("Payment proof not found");
        error.status = 404;
        throw error;
      }

      const now = new Date();
      proof.status = "VERIFIED";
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
              `Cannot confirm number #${num.number}: missing holder userId.`,
            );
            err.status = 400;
            throw err;
          }

          await num.update(
            {
              status: "CONFIRMED",
              userId: holderId,
              confirmedAt: now,
              confirmedById: reviewerId,
              expiresAt: null,
            },
            { transaction: t },
          );

          confirmedNumbers.push(num);
        }
      }

      await t.commit();

      const { broadcastNumberUpdate } = require("../../utils/realtime");
      for (const gNum of confirmedNumbers) {
        broadcastNumberUpdate({
          gameId: proof.gameId,
          numberId: gNum.id,
          number: gNum.number,
          status: "CONFIRMED",
        });
      }

      try {
        const notificationService = require("../notifications/notification.service");
        const numDisplay =
          confirmedNumbers.length > 0
            ? confirmedNumbers.map((n) => `#${n.number}`).join(", ")
            : `#${proof.numberId}`;
        await notificationService.createNotification({
          userId: proof.userId,
          title: "✅ Payment Confirmed",
          message: `Your payment for ${numDisplay} has been confirmed. You are officially entered into the draw!`,
          type: "PAYMENT",
          metadata: { numberIds: targetIds, proofId: proof.id },
        });
      } catch (notifErr) {
        console.error(
          "Error sending payment confirm notification:",
          notifErr.message,
        );
      }

      return proof;
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }

  async verifyPayment(paymentId, status, adminId, reason = null) {
    if (status === "APPROVED" || status === "VERIFIED") {
      return await this.verify(paymentId, adminId);
    } else if (status === "REJECTED") {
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
        const error = new Error("Payment proof not found");
        error.status = 404;
        throw error;
      }

      proof.status = "REJECTED";
      proof.reviewNote = note || "Rejected by administrator";
      proof.reviewedBy = reviewerId;
      proof.reviewedAt = new Date();
      await proof.save({ transaction: t });

      const targetIds = resolveNumberIds(proof);
      let releasedNumbers = [];

      if (targetIds.length > 0) {
        releasedNumbers = await GameNumber.findAll({
          where: { id: { [Op.in]: targetIds }, status: "RESERVED" },
          transaction: t,
        });

        await GameNumber.update(
          {
            status: "AVAILABLE",
            userId: null,
            reservedAt: null,
            confirmedAt: null,
            confirmedById: null,
            expiresAt: null,
          },
          {
            where: { id: { [Op.in]: targetIds }, status: "RESERVED" },
            transaction: t,
          },
        );
      }

      await t.commit();

      const { broadcastNumberUpdate } = require("../../utils/realtime");
      for (const gNum of releasedNumbers) {
        broadcastNumberUpdate({
          gameId: proof.gameId,
          numberId: gNum.id,
          number: gNum.number,
          status: "AVAILABLE",
        });
      }

      try {
        const notificationService = require("../notifications/notification.service");
        const numDisplay =
          releasedNumbers.length > 0
            ? releasedNumbers.map((n) => `#${n.number}`).join(", ")
            : `#${proof.numberId}`;
        await notificationService.createNotification({
          userId: proof.userId,
          title: "❌ Payment Proof Rejected",
          message: `Your payment for ${numDisplay} was rejected: ${note || "Invalid payment receipt"}. The number(s) have been released back to available.`,
          type: "PAYMENT",
          metadata: { numberIds: targetIds, proofId: proof.id },
        });
      } catch (notifErr) {
        console.error(
          "Error sending payment reject notification:",
          notifErr.message,
        );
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
      action: "PAYMENT_MISTAKE_REPORT",
      reason: reason || "Mistake reported during payment audit",
      details: { proofId: Number(id) },
    });
  }
}

module.exports = new PaymentService();
