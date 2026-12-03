const { createHmac, randomBytes, randomUUID } = require('crypto');
const { performance } = require('perf_hooks');
const { timingSafeCompare } = require('./utils');

const DOWNLOAD_COOKIE = 'web_clipboard_download';
const DOWNLOAD_TICKET_TTL_MS = 30 * 60 * 1000;
const DOWNLOAD_TICKET_PATTERN = new RegExp(`(?:^|;\\s*)${DOWNLOAD_COOKIE}=(\\d{1,15})\\.([a-z0-9_-]{0,32})\\.([A-Za-z0-9_-]{43})(?:;|$)`);
const downloadTicketKey = randomBytes(32);

function issueDownloadTicket(req, res, { userId = null, accessVersion = '' } = {}) {
  const downloadPath = req.baseUrl + req.path;
  const payload = `${Date.now() + DOWNLOAD_TICKET_TTL_MS}.${userId ?? ''}`;
  const signature = signTicket(downloadPath, payload, accessVersion);

  return res.set('Cache-Control', 'no-store').cookie(DOWNLOAD_COOKIE, `${payload}.${signature}`, {
    path: downloadPath,
    maxAge: DOWNLOAD_TICKET_TTL_MS,
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure
  }).status(204).end();
}

function requireDownloadTicket(getAccessVersion) {
  return (req, res, next) => {
    const ticket = readDownloadTicket(req, getAccessVersion);
    if (!ticket) return res.status(401).json({ error: '下载凭证无效或已过期' });

    req.downloadTicket = ticket;
    return next();
  };
}

function readDownloadTicket(req, getAccessVersion) {
  const match = req.get('cookie')?.match(DOWNLOAD_TICKET_PATTERN);
  if (!match) return null;

  const [, expiresAt, encodedUserId, signature] = match;
  if (Number(expiresAt) <= Date.now()) return null;

  const userId = encodedUserId || null;
  const accessVersion = getAccessVersion ? getAccessVersion(userId) : '';
  if (accessVersion === null) return null;

  const expected = signTicket(req.baseUrl + req.path, `${expiresAt}.${encodedUserId}`, accessVersion);
  return timingSafeCompare(signature, expected) ? { userId } : null;
}

function signTicket(downloadPath, payload, accessVersion) {
  return createHmac('sha256', downloadTicketKey)
    .update(JSON.stringify([downloadPath, payload, accessVersion]))
    .digest('base64url');
}

function sendDownload(req, res, { filePath, filename, source, messageId }) {
  const startedAt = performance.now();
  const context = {
    requestId: randomUUID(),
    source,
    messageId,
    method: req.method,
    browserDownload: Boolean(req.downloadTicket),
    hasRange: Boolean(req.get('range'))
  };

  function log(event, details) {
    console.log(JSON.stringify({ time: new Date().toISOString(), event, ...context, ...details }));
  }

  function logResult(event) {
    log(event, {
      status: res.headersSent ? res.statusCode : null,
      durationMs: Math.round(performance.now() - startedAt)
    });
  }

  res.set('X-Request-Id', context.requestId);
  if (req.downloadTicket) res.set('Cache-Control', 'private, no-store');
  res.once('finish', () => {
    logResult(res.statusCode < 400 ? 'download.completed' : 'download.failed');
  });
  res.once('close', () => {
    if (!res.writableFinished) logResult('download.aborted');
  });
  log('download.started');

  return res.download(filePath, filename);
}

module.exports = { issueDownloadTicket, requireDownloadTicket, sendDownload };
