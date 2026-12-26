const { Buffer } = require("node:buffer");

const MAX_RAW_UPLOAD_BYTES = 10 * 1024 * 1024 - 1;
const MAX_ENCODED_DATAURL_CHARS = Math.ceil((MAX_RAW_UPLOAD_BYTES * 4) / 3) + 512;
const MAX_IMAGE_DIMENSION = 10000;
const MAX_IMAGE_PIXELS = 40 * 1000 * 1000;

const ALLOWED_MODES = {
  image: new Set(["image/jpeg", "image/png", "image/webp"]),
  doc_or_image: new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]),
  spreadsheet_or_doc: new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "text/csv"])
};

const MIME_ALIAS_MAP = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "application/x-pdf": "application/pdf",
  "text/x-csv": "text/csv",
  "application/csv": "text/csv"
};

function normalizeMime(mime) {
  const m = String(mime || "").trim().toLowerCase().split(";")[0];
  return MIME_ALIAS_MAP[m] || m;
}

function sanitizeFilename(name, fallback = "document") {
  const cleaned = String(name || fallback)
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, "_")
    .replace(/\.\.+/g, ".")
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function formatMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(2);
}

function isExecutableOrActiveThreatHeader(buf) {
  if (!buf || buf.length < 2) return null;
  if ((buf[0] === 0x4d && buf[1] === 0x5a) || (buf[0] === 0x5a && buf[1] === 0x4d)) {
    return "Executable binary (MZ/PE) is blocked";
  }
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    return "ELF executable binary is blocked";
  }
  const headText = buf.slice(0, Math.min(buf.length, 4096)).toString("latin1").trimStart().toLowerCase();
  if (
    headText.startsWith("#!") ||
    headText.startsWith("<?php") ||
    headText.startsWith("<!doctype") ||
    headText.startsWith("<html") ||
    headText.startsWith("<script") ||
    headText.startsWith("<svg") ||
    headText.startsWith("<iframe") ||
    (headText.startsWith("<?xml") && /<svg[\s>]/i.test(headText))
  ) {
    return "Executable script / HTML / SVG content is blocked";
  }
  return null;
}

function scanBufferForEmbeddedScripts(buf, limitBytes = 256 * 1024) {
  const scanLimit = Math.min(buf.length, limitBytes);
  const sample = buf.slice(0, scanLimit).toString("latin1").toLowerCase();
  const tailSample = buf.length > scanLimit ? buf.slice(Math.max(0, buf.length - 65536)).toString("latin1").toLowerCase() : "";
  const combined = sample + "\n" + tailSample;
  if (
    combined.includes("<?php") ||
    combined.includes("<script") ||
    combined.includes("javascript:") ||
    combined.includes("vbscript:") ||
    combined.includes("onload=") ||
    combined.includes("onerror=")
  ) {
    return "Suspicious embedded script payload detected in file";
  }
  return null;
}

function verifyPngSignature(buf) {
  if (
    buf.length < 33 ||
    buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47 ||
    buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
  ) {
    return null;
  }
  if (buf.slice(12, 16).toString("ascii") !== "IHDR") {
    return { error: "Corrupt PNG header (missing IHDR)" };
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!width || !height || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
    return { error: `PNG dimensions (${width}x${height}) exceed safe server pixel limits` };
  }
  const scriptHit = scanBufferForEmbeddedScripts(buf);
  if (scriptHit) return { error: scriptHit };
  return { mime: "image/png", width, height };
}

function verifyJpegSignature(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let offset = 2;
  let width = 0;
  let height = 0;
  while (offset + 3 < buf.length) {
    if (buf[offset] !== 0xff) break;
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) break;
    const marker = buf[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2) break;
    const isSOF =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSOF && offset + 6 < buf.length) {
      height = buf.readUInt16BE(offset + 3);
      width = buf.readUInt16BE(offset + 5);
      break;
    }
    offset += segLen;
  }
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
    return { error: `JPEG dimensions (${width}x${height}) exceed safe server pixel limits` };
  }
  const scriptHit = scanBufferForEmbeddedScripts(buf);
  if (scriptHit) return { error: scriptHit };
  return { mime: "image/jpeg", width, height };
}

function verifyWebpSignature(buf) {
  if (buf.length < 16) return null;
  if (buf.slice(0, 4).toString("ascii") !== "RIFF" || buf.slice(8, 12).toString("ascii") !== "WEBP") {
    return null;
  }
  let width = 0;
  let height = 0;
  const chunk = buf.slice(12, 16).toString("ascii");
  if (chunk === "VP8 " && buf.length >= 30) {
    width = buf.readUInt16LE(26) & 0x3fff;
    height = buf.readUInt16LE(28) & 0x3fff;
  } else if (chunk === "VP8L" && buf.length >= 25) {
    const bits = buf.readUInt32LE(21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >> 14) & 0x3fff) + 1;
  } else if (chunk === "VP8X" && buf.length >= 30) {
    width = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
    height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
  }
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
    return { error: `WebP dimensions (${width}x${height}) exceed safe server pixel limits` };
  }
  const scriptHit = scanBufferForEmbeddedScripts(buf);
  if (scriptHit) return { error: scriptHit };
  return { mime: "image/webp", width, height };
}

function verifyPdfSignatureAndSecurity(buf) {
  if (buf.length < 8) return null;
  const headerSlice = buf.slice(0, 32).toString("latin1");
  const pdfIdx = headerSlice.indexOf("%PDF-");
  if (pdfIdx < 0 || pdfIdx > 16) return null;
  const tailSlice = buf.slice(Math.max(0, buf.length - 4096)).toString("latin1");
  if (!tailSlice.includes("%%EOF")) {
    return { error: "Corrupt or truncated PDF file (missing %%EOF marker)" };
  }
  const fullLatin1 = buf.toString("latin1");
  if (/\/JavaScript(?=[\s\/<\[\(>]|$)|\/Launch(?=[\s\/<\[\(>])|\/EmbeddedFile/i.test(fullLatin1)) {
    return { error: "PDF containing active script or embedded files is blocked" };
  }
  return { mime: "application/pdf" };
}

function detectAndValidateBinary(buf, declaredMime, mode = "image") {
  const allowedSet = ALLOWED_MODES[mode] || ALLOWED_MODES.doc_or_image;
  const threat = isExecutableOrActiveThreatHeader(buf);
  if (threat) return { ok: false, error: threat };

  let detected = null;
  const pngRes = verifyPngSignature(buf);
  if (pngRes) {
    if (pngRes.error) return { ok: false, error: pngRes.error };
    detected = pngRes;
  }
  if (!detected) {
    const jpgRes = verifyJpegSignature(buf);
    if (jpgRes) {
      if (jpgRes.error) return { ok: false, error: jpgRes.error };
      detected = jpgRes;
    }
  }
  if (!detected) {
    const webpRes = verifyWebpSignature(buf);
    if (webpRes) {
      if (webpRes.error) return { ok: false, error: webpRes.error };
      detected = webpRes;
    }
  }
  if (!detected) {
    const pdfRes = verifyPdfSignatureAndSecurity(buf);
    if (pdfRes) {
      if (pdfRes.error) return { ok: false, error: pdfRes.error };
      detected = pdfRes;
    }
  }

  if (!detected || !allowedSet.has(detected.mime)) {
    return {
      ok: false,
      error: `Unsupported or spoofed file signature. Allowed types: ${Array.from(allowedSet).join(", ")}`
    };
  }

  const normDeclared = normalizeMime(declaredMime);
  if (normDeclared && normDeclared !== "application/octet-stream" && normDeclared !== detected.mime) {
    return {
      ok: false,
      error: `MIME spoofing blocked: header claims ${normDeclared} but file signature is ${detected.mime}`
    };
  }

  return { ok: true, mime: detected.mime, details: detected };
}

function validateAndNormalizeUpload(rawInput, opts = {}) {
  const { mode = "image", allowEmpty = true, label = "Image" } = opts;

  if (rawInput === undefined || rawInput === null || String(rawInput).trim() === "") {
    if (allowEmpty) return { ok: true, value: null };
    return { ok: false, error: `${label} is required` };
  }

  if (typeof rawInput !== "string") {
    return { ok: false, error: `${label} must be a valid encoded document` };
  }

  const trimmed = rawInput.trim();
  if (trimmed.length > MAX_ENCODED_DATAURL_CHARS) {
    return { ok: false, error: `${label} exceeds the strict < 10 MB upload limit` };
  }

  const match = /^data:([a-zA-Z0-9.+\-\/]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(trimmed);
  if (!match) {
    return { ok: false, error: `${label} format is invalid or contains an unverified non-base64 URI` };
  }

  const declaredMime = normalizeMime(match[1]);
  const b64Clean = match[2].replace(/[\r\n]/g, "");
  const estimatedBytes = Math.floor((b64Clean.length * 3) / 4);
  if (estimatedBytes <= 0 || estimatedBytes > MAX_RAW_UPLOAD_BYTES) {
    return { ok: false, error: `${label} size (~${formatMB(estimatedBytes)} MB) must be below 10 MB` };
  }

  const buf = Buffer.from(b64Clean, "base64");
  if (!buf || buf.length === 0 || buf.length > MAX_RAW_UPLOAD_BYTES) {
    return { ok: false, error: `${label} decoded size must be below 10 MB` };
  }

  const sigCheck = detectAndValidateBinary(buf, declaredMime, mode);
  if (!sigCheck.ok) {
    return { ok: false, error: `${label} rejected: ${sigCheck.error}` };
  }

  const canonicalDataUrl = `data:${sigCheck.mime};base64,${buf.toString("base64")}`;
  return {
    ok: true,
    value: canonicalDataUrl,
    mime: sigCheck.mime,
    bytes: buf.length,
    width: sigCheck.details?.width || null,
    height: sigCheck.details?.height || null,
    buffer: buf
  };
}

function parseStoredDataUrlForDownload(storedValue, mode = "doc_or_image") {
  if (!storedValue || typeof storedValue !== "string") return null;
  const m = /^data:([a-zA-Z0-9.+\-\/]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(storedValue.trim());
  if (!m) return null;
  const declaredMime = normalizeMime(m[1]);
  const buf = Buffer.from(m[2].replace(/[\r\n]/g, ""), "base64");
  const sig = detectAndValidateBinary(buf, declaredMime, mode);
  if (!sig.ok) return null;
  return { mime: sig.mime, buffer: buf };
}

function applyNoIndexSecurityHeaders(res, filename = "document", mime = "application/octet-stream", forceDownload = false) {
  const safeName = sanitizeFilename(filename, "document");
  const isInlineSafe =
    !forceDownload &&
    (mime === "application/pdf" || mime === "image/jpeg" || mime === "image/png" || mime === "image/webp");
  res.setHeader("Content-Type", mime);
  res.setHeader("Content-Disposition", `${isInlineSafe ? "inline" : "attachment"}; filename="${safeName}"`);
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
}

module.exports = {
  MAX_RAW_UPLOAD_BYTES,
  sanitizeFilename,
  detectAndValidateBinary,
  validateAndNormalizeUpload,
  parseStoredDataUrlForDownload,
  applyNoIndexSecurityHeaders
};
