'use strict';

const { cleanText } = require('./format');
function addressKey(value) {
  return cleanText(value).normalize('NFC').replace(/[,\s]+/g, ' ').toLowerCase();
}
function parsePoint(raw, address) {
  if (typeof raw !== 'string' || raw.length > 2000 || !addressKey(address)) return null;
  try {
    const { address: selected, lat, lon } = JSON.parse(raw);
    if (typeof selected !== 'string' || addressKey(selected) !== addressKey(address)) return null;
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) return null;
    return { address: cleanText(address), lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
  } catch {
    return null;
  }
}
function trackedEntity(value) {
  return typeof value === 'string' && /^(?:person|device_tracker)\.[a-z0-9_]+$/.test(value) ? value : '';
}
function defaultSite(client) {
  return cleanText(client?.billing_address || client?.jobsite_address);
}
function clientSitePoint(client, address) {
  return parsePoint(client?.billing_address_point, address) || parsePoint(client?.jobsite_point, address);
}
module.exports = { addressKey, parsePoint, trackedEntity, defaultSite, clientSitePoint };
