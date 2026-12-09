
const axios = require('axios');
const { normalizePhone } = require('./phone');

const SMS_API_URL =process.env.SMS_API_URL || 'https://smsethiopia.com/api/sms/send';
const SMS_API_KEY = process.env.SMS_API_KEY || '';
const SMS_ENABLED = process.env.SMS_ENABLED === 'true';
const SMS_AFRO_URL=process.env.SMS_AFRO_URL || 'https://api.afromessage.com/api/send'
async function sendSms(phone, text) {
  const normalized = normalizePhone(phone);

  if (!normalized) {
    throw new Error(`Invalid Ethiopian phone number: ${phone}`);
  }
  const msisdn = normalized.replace(/^\+/, '');
  if (!SMS_ENABLED || !SMS_API_KEY) {
    console.log(`[SMS DEV LOG] To: ${msisdn} | Message: ${text}`);

    return {
      status: 'skipped',
      msisdn,
      message: 'SMS disabled or API key missing',
    };
  }

  const response = await axios.post(
     SMS_API_URL,
    { msisdn, text },
    {
      headers: {
        KEY: SMS_API_KEY,
        'Content-Type': 'application/json',
      },
    }
  );

  return response.data;
}

async function sendAfroSMS(to, message) {
  const phone = normalizePhone(to);

  if (!phone) {
    throw new Error(`Invalid Ethiopian phone number: ${to}`);
  }

  const token = process.env.AFROMESSAGE_TOKEN;

  if (!token) {
    throw new Error('AFROMESSAGE_TOKEN is not configured on the server.');
  }

  const payload = {
    to: phone,
    message,
  };

  if (process.env.AFROMESSAGE_IDENTIFIER_ID) {
    payload.from = process.env.AFROMESSAGE_IDENTIFIER_ID;
  }

  const response = await axios.post(
    SMS_AFRO_URL,
    payload,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    }
  );

  const data = response.data;

  if (data?.acknowledge !== 'success') {
    throw new Error(
      data?.response?.errors?.[0] ||
      'Failed to send SMS via AfroMessage.'
    );
  }

  return data;
}

module.exports = {
  sendAfroSMS,
  sendSms,
};
