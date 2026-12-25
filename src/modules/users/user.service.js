const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const User = require("./user.model");
const crypto = require("crypto");
const { UniqueConstraintError } = require("sequelize");
const { normalizePhone } = require("../../utils/phone");
const { sendSms, sendAfroSMS } = require("../../utils/smsService");

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error(
    "JWT_SECRET is missing or too short (use at least 32 random characters)",
  );
}

function httpError(status, message, data) {
  const e = new Error(message);
  e.status = status;
  if (data) e.data = data;
  return e;
}
const ALLOWED_ROLES = ["PLAYER", "ADMIN"];
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

class UserService {
  generateToken(user) {
    return jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: process.env.JWT_EXPIRES_IN || "1d",
    });
  }

  async generateUniqueActivationCode() {
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = crypto.randomInt(100000, 1000000).toString(); // 6 digits, secure
      const taken = await User.findOne({
        where: { activationCode: code },
        attributes: ["id"],
      });
      if (!taken) return code;
    }
    throw new Error(
      "Could not generate a unique activation code. Please try again.",
    );
  }

  formatUserResponse(user) {
    // <-- inside the class
    const fullName =
      `${user.firstName || ""} ${user.lastName || ""}`.trim() ||
      user.phoneNumber;
    return {
      token: this.generateToken(user),
      user: {
        id: String(user.id),
        name: fullName,
        phone: user.phoneNumber,
        role: user.role,
        hasPassword: Boolean(user.password),
      },
      success: true,
    };
  }

  async login(phoneNumber, activationCode, password) {
    const phone = normalizePhone(phoneNumber);
    if (!phone) throw httpError(400, "Please enter a valid phone number.");
    const code = activationCode ? String(activationCode).trim() : "";
    const pass = password ? String(password) : "";

    const user = await User.findOne({ where: { phoneNumber: phone } });
    if (!user)
      throw httpError(
        404,
        "Phone number is not registered. Please register first.",
      );
    if (user.status === "BLOCKED")
      throw httpError(403, "This account is blocked. Please contact Admin.");

    const now = new Date();

    if (!user.isActivated) {
      const info = { requiresActivation: true, phone: user.phoneNumber };

      // Step A: no code yet -> frontend shows the activation code input
      if (!code) {
        throw httpError(
          403,
          "Please enter the activation code provided by Admin.",
          info,
        );
      }
      // Step B: wrong code
      if (!user.activationCode || !safeEqual(user.activationCode, code)) {
        throw httpError(
          400,
          "Invalid activation code. Please check with Admin.",
          info,
        );
      }
      // Step C: correct code -> activate (single update)
      if (!user.isActivated) {
        await user.update({
          isActivated: true,
          activationCode: null,
        });
      }

      await user.update({
        lastLoginAt: now,
        lastActiveAt: now,
      });
    }

    //Password check: mandatory for ADMIN, or for any PLAYER who has set a password
    if (user.role === "ADMIN" || Boolean(user.password)) {
      if (!pass) {
        throw httpError(403, "Password is required for this account.", {
          requiresPassword: true,
          phone: user.phoneNumber,
        });
      }
      if (!user.password || !(await bcrypt.compare(pass, user.password))) {
        throw httpError(401, "Invalid password.", { requiresPassword: true });
      }
    }

    if (user.isActivated) {
      await user.update({ lastLoginAt: now, lastActiveAt: now });
    }

    return this.formatUserResponse(user);
  }

  async register({ firstName, lastName, phoneNumber, password }) {
    const phone = normalizePhone(phoneNumber);
    if (!phone) throw httpError(400, "Please enter a valid phone number.");

    const first = firstName ? String(firstName).trim() : "";
    if (!first) throw httpError(400, "First name is required.");
    const last = lastName ? String(lastName).trim() : "";
    const rawPassword = password ? String(password) : "";
    if (rawPassword && rawPassword.length < 4) {
      throw httpError(400, "Password must be at least 4 digits.");
    }
    const hashedPassword = rawPassword
      ? await bcrypt.hash(rawPassword, 10)
      : null;

    const existing = await User.findOne({ where: { phoneNumber: phone } });
    if (existing)
      throw httpError(409, "Phone number already registered. Please log in.");

    try {
      // Admin bootstrap: ONLY the phone in ADMIN_PHONE, and ONLY if no admin exists yet
      const adminPhone = normalizePhone(process.env.ADMIN_PHONE);
      const adminCount = await User.count({ where: { role: "ADMIN" } });

      if (adminPhone && phone === adminPhone && adminCount === 0) {
        if (!hashedPassword) {
          throw httpError(
            400,
            "Admin account requires a password (at least 4 characters).",
          );
        }
        const now = new Date();
        const admin = await User.create({
          firstName: first,
          lastName: last,
          phoneNumber: phone,
          role: "ADMIN",
          password: hashedPassword,
          isActivated: true,
          lastLoginAt: now,
          lastActiveAt: now,
        });

        return {
          success: true,
          message: "Admin account created. You can log in now.",
          user: {
            id: String(admin.id),
            name: `${admin.firstName} ${admin.lastName || ""}`.trim(),
            phone: admin.phoneNumber,
            role: admin.role,
            hasPassword: true,
          },
        };
      }

      // Normal player
      let user;
      let code = null;

      if (hashedPassword) {
        user = await User.create({
          firstName: first,
          lastName: last,
          phoneNumber: phone,
          role: "PLAYER",
          password: hashedPassword,
          isActivated: true,
          activationCode: null,
        });
      } else {
        code = await this.generateUniqueActivationCode();
        user = await User.create({
          firstName: first,
          lastName: last,
          phoneNumber: phone,
          role: "PLAYER",
          password: null,
          isActivated: true,
          activationCode: code,
        });

        try {
          await sendSms(
            user.phoneNumber,
            `Your registration was successful. Your Activation code for shaggee winner is ${code}`,
          );
        } catch (error) {
          console.error("Registration SMS failed:", error.message);
        }
      }

      return {
        success: true,
        message: hashedPassword
          ? "Registration successful. You can log in now."
          : "Registration successful. You get your Activation code for shaggee winner via SMS. If not, contact admin!",
        user: {
          id: String(user.id),
          name: `${user.firstName} ${user.lastName || ""}`.trim(),
          phone: user.phoneNumber,
          role: user.role,
          hasPassword: Boolean(user.password),
        },
      };
    } catch (err) {
      if (err instanceof UniqueConstraintError) {
        throw httpError(409, "Phone number already registered. Please log in.");
      }
      throw err;
    }
  }

  async getProfile(userId) {
    const user = await User.findByPk(userId, {
      attributes: [
        "id",
        "firstName",
        "lastName",
        "phoneNumber",
        "role",
        "createdAt",
      ],
    });
    if (!user) {
      const error = new Error("User not found");
      error.status = 404;
      throw error;
    }
    return {
      id: String(user.id),
      name: `${user.firstName} ${user.lastName || ""}`.trim(),
      phone: user.phoneNumber,
      role: user.role,
    };
  }

  async getAllUsers() {
    return await User.findAll({
      attributes: [
        "id",
        "firstName",
        "lastName",
        "phoneNumber",
        "role",
        "isActivated",
        "activationCode",
        "lastLoginAt",
        "lastActiveAt",
        "createdAt",
        "updatedAt",
      ],
      order: [["createdAt", "DESC"]],
    });
  }
  async updateActivation(userId, isActivated) {
    const user = await User.findByPk(userId);
    if (!user) {
      const error = new Error("User not found");
      error.status = 404;
      throw error;
    }

    await user.update({ isActivated: Boolean(isActivated) });
    return user;
  }

  async updateProfile(
    userId,
    { name, phoneNumber, currentPassword, newPassword },
  ) {
    const user = await User.findByPk(userId);
    if (!user) {
      const error = new Error("User not found");
      error.status = 404;
      throw error;
    }

    const cleanName = name ? name.trim() : "";
    const cleanPhone = phoneNumber ? phoneNumber.trim() : user.phoneNumber;

    if (!cleanName) {
      const error = new Error("Full name is required.");
      error.status = 400;
      throw error;
    }

    if (!cleanPhone) {
      const error = new Error("Phone number is required.");
      error.status = 400;
      throw error;
    }

    // Check if phone number is taken by another user
    if (cleanPhone !== user.phoneNumber) {
      const existing = await User.findOne({
        where: { phoneNumber: cleanPhone },
      });
      if (existing && String(existing.id) !== String(user.id)) {
        const error = new Error(
          "Phone number is already in use by another account.",
        );
        error.status = 409;
        throw error;
      }
    }

    // Split full name into firstName and lastName
    const nameParts = cleanName.split(/\s+/);
    const firstName = nameParts[0];
    const lastName = nameParts.slice(1).join(" ");

    const updates = {
      firstName,
      lastName,
      phoneNumber: cleanPhone,
    };

    if (newPassword && String(newPassword).trim()) {
      const cleanNew = String(newPassword);
      if (cleanNew.length < 4) {
        throw httpError(400, "New password must be at least 4 characters.");
      }
      if (user.password) {
        if (!currentPassword) {
          throw httpError(
            400,
            "Current password is required to set a new password.",
          );
        }
        const ok = await bcrypt.compare(String(currentPassword), user.password);
        if (!ok) {
          throw httpError(401, "Current password is incorrect.");
        }
      }
      updates.password = await bcrypt.hash(cleanNew, 10);
    }

    await user.update(updates);

    return this.formatUserResponse(user);
  }
  async updateUserByAdmin(
    userId,
    { firstName, lastName, phoneNumber, newRole, role },
    requesterId,
  ) {
    const user = await User.findByPk(userId);
    if (!user) {
      const err = new Error("Player not found.");
      err.status = 404;
      throw err;
    }

    // Support either `newRole` or `role` from the request body
    const incomingRole = newRole ?? role;
    let updatedRole = user.role;

    if (incomingRole && String(incomingRole).trim() !== "") {
      const normalizedRole = String(incomingRole).trim().toUpperCase();

      if (!ALLOWED_ROLES.includes(normalizedRole)) {
        const err = new Error(
          `Invalid role. Allowed: ${ALLOWED_ROLES.join(", ")}`,
        );
        err.status = 400;
        throw err;
      }

      if (
        requesterId &&
        Number(userId) === Number(requesterId) &&
        normalizedRole !== "ADMIN"
      ) {
        const err = new Error("You cannot remove your own ADMIN role.");
        err.status = 400;
        throw err;
      }

      updatedRole = normalizedRole;
    }

    await user.update({
      firstName: firstName?.trim() || user.firstName,
      lastName: lastName?.trim() || user.lastName,
      phoneNumber: phoneNumber?.trim() || user.phoneNumber,
      role: updatedRole,
    });

    return user;
  }
  async deleteUser(userId) {
    const user = await User.findByPk(userId);
    if (!user) {
      const err = new Error("Player not found.");
      err.status = 404;
      throw err;
    }
    await user.destroy();
    return true;
  }
  async toggleActivation(userId, isActivated) {
    const user = await User.findByPk(userId);
    if (!user) {
      const err = new Error("Player not found.");
      err.status = 404;
      throw err;
    }

    const nextState =
      typeof isActivated === "boolean" ? isActivated : !user.isActivated;

    await user.update({ isActivated: nextState });
    return user;
  }

  // Add inside UserService class right below register():
  async registerAndSendCode({ firstName, lastName, phoneNumber }) {
    const cleanPhone = phoneNumber.trim();
    const existing = await User.findOne({ where: { phoneNumber: cleanPhone } });

    if (existing) {
      const error = new Error(
        "Phone number already registered. Please log in.",
      );
      error.status = 409;
      throw error;
    }

    const code = await this.generateUniqueActivationCode();

    const user = await User.create({
      firstName: firstName.trim(),
      lastName: lastName ? lastName.trim() : "",
      phoneNumber: cleanPhone,
      role: "PLAYER",
      isActivated: false,
      activationCode: code,
    });

    // Send the generated activationCode automatically via AfroMessage SMS
    await sendAfroSMS(
      cleanPhone,
      `Your activation code is ${code}. Enter this code when logging in.`,
    );

    const token = this.generateToken(user);
    const fullName = `${user.firstName} ${user.lastName || ""}`.trim();

    return {
      token,
      user: {
        id: String(user.id),
        name: fullName,
        phone: user.phoneNumber,
        role: user.role,
        hasPassword: Boolean(user.password),
      },
      message:
        "Registration successful. Activation code sent to your phone via SMS.",
      success: true,
    };
  }
  async requestPasswordReset(identifier) {
    console.log("identifyer", identifier);
    const raw = String(identifier || "").trim();
    if (!raw) {
      const err = new Error("Phone number is required.");
      err.status = 400;
      throw err;
    }

    const phone = normalizePhone(raw);

    if (!phone) {
      const err = new Error("Enter a valid phone number");
      err.status = 400;
      throw err;
    }

    const where = { phoneNumber: phone };
    const user = await User.findOne({ where });

    if (!user) {
      return {
        message:
          "If an account matches those details, a reset code has been sent.",
      };
    }

    const code = await this.generateUniqueActivationCode();
    await user.update({ activationCode: code });

    // TODO: Send SMS to user.phoneNumber with `code`
    await sendSms(
      user.phoneNumber,
      `Your Password reset code for shagge winner is ${code} `,
    );

    const isProd = process.env.NODE_ENV === "production";
    return {
      message: "Verification code generated.",
      ...(!isProd || !process.env.SMS_PROVIDER_ENABLED
        ? { resetCode: code }
        : {}),
    };
  }
  async resetPassword({ identifier, code, newPassword }) {
    const raw = String(identifier || "").trim();
    const cleanCode = String(code || "").trim();

    if (!raw || !cleanCode || !newPassword) {
      const err = new Error(
        "Phone, verification code, and new password are required.",
      );
      err.status = 400;
      throw err;
    }

    if (String(newPassword).length < 6) {
      const err = new Error("New password must be at least 6 characters.");
      err.status = 400;
      throw err;
    }

    const phone = normalizePhone(raw);

    if (!phone) {
      const err = new Error("Enter a valid phone number or email address.");
      err.status = 400;
      throw err;
    }

    const where = { phoneNumber: phone, activationCode: cleanCode };

    const user = await User.findOne({ where });

    if (!user) {
      const err = new Error("Invalid phone/email or verification code.");
      err.status = 400;
      throw err;
    }

    const hashed = await bcrypt.hash(String(newPassword), 10);

    await user.update({
      password: hashed,
      activationCode: null,
    });

    return {
      message:
        "Password reset successful. You can now log in with your new password.",
    };
  }

  async updateRole(targetUserId, newRole, requesterId) {
    const normalizedRole = String(newRole || "").toUpperCase();

    if (!ALLOWED_ROLES.includes(normalizedRole)) {
      const err = new Error(
        `Invalid role. Allowed: ${ALLOWED_ROLES.join(", ")}`,
      );
      err.status = 400;
      throw err;
    }

    if (
      Number(targetUserId) === Number(requesterId) &&
      normalizedRole !== "ADMIN"
    ) {
      const err = new Error("You cannot remove your own ADMIN role.");
      err.status = 400;
      throw err;
    }

    const user = await User.findByPk(Number(targetUserId), {
      attributes: ["id", "phoneNumber", "role"],
    });

    if (!user) {
      const err = new Error("User not found.");
      err.status = 404;
      throw err;
    }

    user.role = normalizedRole;
    await user.save();

    return user.toJSON();
  }
}

module.exports = new UserService();
