const paymentService = require('./payment.service');

function parseNumberArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [raw];
    } catch {
      return raw.split(',').map((v) => v.trim());
    }
  }
  return [];
}

class PaymentController {
  async checkReference(req, res, next) {
    try {
      const reference =
        req.query.reference ||
        req.query.transactionReference ||
        req.body?.reference;
      const provider =
        req.query.provider ||
        req.query.paymentMethod ||
        req.body?.provider;
      const reservationId = req.query.reservationId || req.query.numberId;
      const gameId = req.query.gameId;
      const userId = req.user ? req.user.id : (req.query.userId || req.body?.userId);

      const result = await paymentService.checkReference({
        reference,
        provider,
        userId,
        gameId,
        numberId: reservationId,
      });

      return res.json(result);
    } catch (err) {
      next(err);
    }
  }

  async uploadProof(req, res, next) {
    try {
      const singleId = Number(
        req.params.numberId ||
          req.params.reservationId ||
          req.body.numberId ||
          req.body.reservationId
      );
      const numberIds = [
        ...parseNumberArray(req.body.numberIds),
        ...parseNumberArray(req.body.numbers),
      ];

      if (!singleId && numberIds.length === 0) {
        return res.status(400).json({ message: 'At least one number ID is required' });
      }

      const {
        provider,
        paymentMethod,
        transactionReference,
        referenceNumber,
        proofUrl,
        screenshotUrl,
        imageUrl,
        amount,
        gameId,
      } = req.body;
      const userId = req.user ? req.user.id : req.body.userId;

    const paymentProof = await paymentService.uploadProof({
      numberId: singleId || undefined,
      numberIds: req.body.numberIds,
      numbers: req.body.numbers,
      userId,
      provider: provider || paymentMethod,
      transactionReference: transactionReference || referenceNumber,
      proofUrl: proofUrl || screenshotUrl || imageUrl,
      gameId,
      file: req.file,
      amount,
    });

      return res.status(201).json({
        message: 'Payment proof submitted successfully for verification',
        paymentProof,
      });
    } catch (err) {
      if (err.status) {
        return res.status(err.status).json({ message: err.message });
      }
      next(err);
    }
  }

  async submitPayment(req, res, next) {
    try {
      const proofUrl =
        req.body.screenshotUrl ||
        req.body.proofUrl ||
        req.body.imageUrl ||
        null;

      const userId = req.user ? req.user.id : req.body.userId;
      const numberIds = [
        ...parseNumberArray(req.body.numberIds),
        ...parseNumberArray(req.body.numbers),
      ];

      const paymentProof = await paymentService.uploadProof({
        numberId: req.body.numberId || req.body.reservationId,
        numberIds,
        userId,
        provider: req.body.provider || req.body.paymentMethod,
        transactionReference: req.body.transactionReference || req.body.referenceNumber,
        proofUrl,
        gameId: req.body.gameId,
        file: req.file,
        amount: req.body.amount,
      });

      return res.status(201).json({
        message: 'Payment proof submitted successfully for verification',
        paymentProof,
      });
    } catch (err) {
      if (err.status) {
        return res.status(err.status).json({ message: err.message });
      }
      next(err);
    }
  }

  async getAll(req, res, next) {
    try {
      const proofs = await paymentService.getAll();
      return res.json(proofs);
    } catch (err) {
      next(err);
    }
  }

  async getAllPayments(req, res, next) {
    return this.getAll(req, res, next);
  }

  async getMyPayments(req, res, next) {
    try {
      const userId = req.user ? req.user.id : req.params.userId;
      const payments = await paymentService.getUserPayments(userId);
      return res.json(payments);
    } catch (err) {
      next(err);
    }
  }

  async getByReservation(req, res, next) {
    try {
      const proofs = await paymentService.getByReservation(req.params.id);
      return res.json(proofs);
    } catch (err) {
      next(err);
    }
  }

  async verify(req, res, next) {
    try {
      const reviewerId = req.user ? req.user.id : 1;
      const proof = await paymentService.verify(req.params.id, reviewerId);
      return res.json(proof);
    } catch (err) {
      if (err.status) {
        return res.status(err.status).json({ message: err.message });
      }
      next(err);
    }
  }

  async approvePayment(req, res, next) {
    return this.verify(req, res, next);
  }

  async reject(req, res, next) {
    try {
      const reviewerId = req.user ? req.user.id : 1;
      const { note, reason } = req.body;
      const proof = await paymentService.reject(req.params.id, note || reason, reviewerId);
      return res.json(proof);
    } catch (err) {
      if (err.status) {
        return res.status(err.status).json({ message: err.message });
      }
      next(err);
    }
  }

  async rejectPayment(req, res, next) {
    return this.reject(req, res, next);
  }

  async reportMistake(req, res, next) {
    try {
      const actorId = req.user ? req.user.id : null;
      const { reason } = req.body;
      const audit = await paymentService.reportMistake(req.params.id, reason, actorId);
      return res.status(201).json({ message: 'Mistake report recorded in audit log', audit });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new PaymentController();