const jwt = require('jsonwebtoken');
const User = require('./user.model');
const crypto = require('crypto');
const { UniqueConstraintError } = require('sequelize');
const { normalizePhone } = require('../../utils/phone');
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET is missing or too short (use at least 32 random characters)');
}

function httpError(status, message, data) {
  const e = new Error(message);
  e.status = status;
  if (data) e.data = data;
  return e;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const {sendAfroSMS}= require("../../utils/smsService")
class UserService {
  generateToken(user) {
  return jwt.sign(
    { id: user.id, role: user.role },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '1d' }
  );
}

async generateUniqueActivationCode() {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = crypto.randomInt(100000, 1000000).toString(); // 6 digits, secure
    const taken = await User.findOne({ where: { activationCode: code }, attributes: ['id'] });
    if (!taken) return code;
  }
  throw new Error('Could not generate a unique activation code. Please try again.');
}

formatUserResponse(user) {           // <-- inside the class
    const fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.phoneNumber;
    return {
      token: this.generateToken(user),
      user: {
        id: String(user.id),
        name: fullName,
        phone: user.phoneNumber,
        role: user.role,
      },
      success: true,
    };
  }

 async login(phoneNumber, activationCode) {
  const phone = normalizePhone(phoneNumber);
  if (!phone) throw httpError(400, 'Please enter a valid phone number.');
  const code = activationCode ? String(activationCode).trim() : '';

  const user = await User.findOne({ where: { phoneNumber: phone } });
  if (!user) throw httpError(404, 'Phone number is not registered. Please register first.');
  if (user.status === 'BLOCKED') throw httpError(403, 'This account is blocked. Please contact Admin.');

  const now = new Date();

  if (!user.isActivated) {
    const info = { requiresActivation: true, phone: user.phoneNumber };

    // Step A: no code yet -> frontend shows the activation code input
    if (!code) {
      throw httpError(403, 'Please enter the activation code provided by Admin.', info);
    }
    // Step B: wrong code
    if (!user.activationCode || !safeEqual(user.activationCode, code)) {
      throw httpError(400, 'Invalid activation code. Please check with Admin.', info);
    }
    // Step C: correct code -> activate (single update)
    await user.update({
      isActivated: true,
      activationCode: null,
      lastLoginAt: now,
      lastActiveAt: now,
    });
  } else {
    await user.update({ lastLoginAt: now, lastActiveAt: now });
  }

  return this.formatUserResponse(user);
}
async register({ firstName, lastName, phoneNumber }) {
  const phone = normalizePhone(phoneNumber);
  if (!phone) throw httpError(400, 'Please enter a valid phone number.');

  const first = firstName ? String(firstName).trim() : '';
  if (!first) throw httpError(400, 'First name is required.');
  const last = lastName ? String(lastName).trim() : '';

  const existing = await User.findOne({ where: { phoneNumber: phone } });
  if (existing) throw httpError(409, 'Phone number already registered. Please log in.');

  try {
    // Admin bootstrap: ONLY the phone in ADMIN_PHONE, and ONLY if no admin exists yet
    const adminPhone = normalizePhone(process.env.ADMIN_PHONE);
    const adminCount = await User.count({ where: { role: 'ADMIN' } });

    if (adminPhone && phone === adminPhone && adminCount === 0) {
      const now = new Date();
      const admin = await User.create({
        firstName: first,
        lastName: last,
        phoneNumber: phone,
        role: 'ADMIN',
        isActivated: true,
        lastLoginAt: now,
        lastActiveAt: now,
      });
      return {
        success: true,
        message: 'Admin account created. You can log in now.',
        user: {
          id: String(admin.id),
          name: `${admin.firstName} ${admin.lastName || ''}`.trim(),
          phone: admin.phoneNumber,
          role: admin.role,
        },
      };
    }

    // Normal player
    const code = await this.generateUniqueActivationCode();
    const user = await User.create({
      firstName: first,
      lastName: last,
      phoneNumber: phone,
      role: 'PLAYER',
      isActivated: false,
      activationCode: code,
    });

    // NO token here: the player must activate through login first
    return {
      success: true,
      message: 'Registration successful. Please get your activation code from Admin to log in.',
      user: {
        id: String(user.id),
        name: `${user.firstName} ${user.lastName || ''}`.trim(),
        phone: user.phoneNumber,
        role: user.role,
      },
    };
  } catch (err) {
    if (err instanceof UniqueConstraintError) {
      throw httpError(409, 'Phone number already registered. Please log in.');
    }
    throw err;
  }
}

  async getProfile(userId) {
    const user = await User.findByPk(userId, {
      attributes: ['id', 'firstName', 'lastName', 'phoneNumber', 'role', 'createdAt'],
    });
    if (!user) {
      const error = new Error('User not found');
      error.status = 404;
      throw error;
    }
    return {
      id: String(user.id),
      name: `${user.firstName} ${user.lastName || ''}`.trim(),
      phone: user.phoneNumber,
      role: user.role,
    };
  }

async getAllUsers() {
  return await User.findAll({
    attributes: [
      'id',
      'firstName',
      'lastName',
      'phoneNumber',
      'role',
      'isActivated',
      'activationCode',
      'lastLoginAt',
      'lastActiveAt',
      'createdAt',
      'updatedAt',
    ],
    order: [['createdAt', 'DESC']],
  });
}
  async updateActivation(userId, isActivated) {
  const user = await User.findByPk(userId);
  if (!user) {
    const error = new Error('User not found');
    error.status = 404;
    throw error;
  }

  await user.update({ isActivated: Boolean(isActivated) });
  return user;
}

async updateProfile(userId, { name, phoneNumber }) {
    const user = await User.findByPk(userId);
    if (!user) {
      const error = new Error('User not found');
      error.status = 404;
      throw error;
    }

    const cleanName = name ? name.trim() : '';
    const cleanPhone = phoneNumber ? phoneNumber.trim() : user.phoneNumber;

    if (!cleanName) {
      const error = new Error('Full name is required.');
      error.status = 400;
      throw error;
    }

    if (!cleanPhone) {
      const error = new Error('Phone number is required.');
      error.status = 400;
      throw error;
    }

    // Check if phone number is taken by another user
    if (cleanPhone !== user.phoneNumber) {
      const existing = await User.findOne({ where: { phoneNumber: cleanPhone } });
      if (existing && String(existing.id) !== String(user.id)) {
        const error = new Error('Phone number is already in use by another account.');
        error.status = 409;
        throw error;
      }
    }

    // Split full name into firstName and lastName
    const nameParts = cleanName.split(/\s+/);
    const firstName = nameParts[0];
    const lastName = nameParts.slice(1).join(' ');

    await user.update({
      firstName,
      lastName,
      phoneNumber: cleanPhone,
    });

    return this.formatUserResponse(user);
  }
  async updateUserByAdmin(userId, { firstName, lastName, phoneNumber }) {
  const user = await User.findByPk(userId);
  if (!user) {
    const err = new Error('Player not found.');
    err.status = 404;
    throw err;
  }
  await user.update({
    firstName: firstName?.trim() || user.firstName,
    lastName: lastName?.trim() || user.lastName,
    phoneNumber: phoneNumber?.trim() || user.phoneNumber,
  });
  return user;
}

async deleteUser(userId) {
  const user = await User.findByPk(userId);
  if (!user) {
    const err = new Error('Player not found.');
    err.status = 404;
    throw err;
  }
  await user.destroy();
  return true;
}
async toggleActivation(userId, isActivated) {
  const user = await User.findByPk(userId);
  if (!user) {
    const err = new Error('Player not found.');
    err.status = 404;
    throw err;
  }

  const nextState =
    typeof isActivated === 'boolean' ? isActivated : !user.isActivated;

  await user.update({ isActivated: nextState });
  return user;
}

// Add inside UserService class right below register():
  async registerAndSendCode({ firstName, lastName, phoneNumber }) {
    const cleanPhone = phoneNumber.trim();
    const existing = await User.findOne({ where: { phoneNumber: cleanPhone } });

    if (existing) {
      const error = new Error('Phone number already registered. Please log in.');
      error.status = 409;
      throw error;
    }

    const code = await this.generateUniqueActivationCode();

    const user = await User.create({
      firstName: firstName.trim(),
      lastName: lastName ? lastName.trim() : '',
      phoneNumber: cleanPhone,
      role: 'PLAYER',
      isActivated: false,
      activationCode: code,
    });

    // Send the generated activationCode automatically via AfroMessage SMS
    await sendAfroSMS(
      cleanPhone,
      `Your activation code is ${code}. Enter this code when logging in.`
    );

    const token = this.generateToken(user);
    const fullName = `${user.firstName} ${user.lastName || ''}`.trim();

    return {
      token,
      user: {
        id: String(user.id),
        name: fullName,
        phone: user.phoneNumber,
        role: user.role,
      },
      message: 'Registration successful. Activation code sent to your phone via SMS.',
      success: true,
    };
  }
}

module.exports = new UserService();

