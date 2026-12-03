'use strict';

const nodemailer = require('nodemailer');

let transportFactory = null;

function setTransportFactory(factory) {
  transportFactory = factory;
}

function resetTransportFactory() {
  transportFactory = null;
}

function transportFor(settings) {
  if (transportFactory) return transportFactory(settings);
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: {
      user: settings.smtp_user,
      pass: settings.smtp_password,
    },
  });
}

function fromAddress(settings) {
  const name = String(settings.smtp_from_name || 'Alex Finitions').replace(/["\r\n]/g, '').trim();
  return `"${name || 'Alex Finitions'}" <${settings.smtp_user}>`;
}

async function sendMessage(settings, message) {
  if (!settings.smtp_password) {
    const error = new Error('missing-password');
    error.code = 'NO_PASSWORD';
    throw error;
  }
  const transport = transportFor(settings);
  return transport.sendMail({
    from: fromAddress(settings),
    to: message.to,
    cc: message.cc || undefined,
    subject: message.subject,
    text: message.text,
    attachments: message.attachments,
  });
}

function describeMailError(error) {
  if (!error || error.code === 'NO_PASSWORD') return 'no-password';
  const text = `${error.code || ''} ${error.responseCode || ''} ${error.message || ''}`.toLowerCase();
  if (
    error.code === 'EAUTH'
    || Number(error.responseCode) === 535
    || text.includes('invalid login')
    || text.includes('username and password')
    || text.includes('authentication')
    || text.includes('badcredentials')
  ) {
    return 'auth';
  }
  return 'failed';
}

module.exports = {
  setTransportFactory,
  resetTransportFactory,
  sendMessage,
  describeMailError,
};
