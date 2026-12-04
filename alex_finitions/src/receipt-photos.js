'use strict';

const multer = require('multer');

const MAX_PHOTOS = 5;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' };
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx']);

function photoType(bytes) {
  if (bytes.length >= 16) {
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
    if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    if (bytes.toString('ascii', 4, 8) === 'ftyp') {
      const end = bytes.readUInt32BE(0);
      if (end < 16 || end > Math.min(bytes.length, 256)) return '';
      for (let i = 8; i + 4 <= end; i += 4) {
        if (i !== 12 && HEIC_BRANDS.has(bytes.toString('ascii', i, i + 4))) return 'image/heic';
      }
    }
  }
  return '';
}

const receive = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES, files: MAX_PHOTOS, fields: 24, fieldSize: 4096, parts: 36 },
}).array('receipt_photos', MAX_PHOTOS);

function receiptUpload(req, res, next) {
  receive(req, res, (error) => {
    if (error?.code === 'LIMIT_FILE_SIZE') req.receiptError = 'Chaque photo doit faire 8 Mo maximum.';
    else if (['LIMIT_FILE_COUNT', 'LIMIT_UNEXPECTED_FILE', 'LIMIT_PART_COUNT'].includes(error?.code)) {
      req.receiptError = 'Ajoute 5 photos maximum par dépense.';
    } else if (error) req.receiptError = 'Impossible de recevoir les photos. Réessaie.';
    next();
  });
}

module.exports = { MAX_PHOTOS, EXTENSIONS, photoType, receiptUpload };
