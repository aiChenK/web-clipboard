const socketOrigins = (process.env.SOCKET_ALLOWED_ORIGINS || '')
  .split(',').map((value) => value.trim()).filter(Boolean).map((value) => {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.href !== url.origin + '/') {
      throw new Error(`SOCKET_ALLOWED_ORIGINS 仅接受 HTTP(S) 来源: ${value}`);
    }
    return url.origin;
  });

function isSameOrigin(req) {
  const { host, origin } = req.headers;
  const target = `${req.protocol}://${host}`;
  return Boolean(host && origin && URL.canParse(target) && new URL(target).origin === origin);
}

function setupTransport(io, app) {
  // Engine.IO 的轮询和升级请求均不经过 Express，复用其协议解析规则判断同源。
  io.engine.use((req, res, next) => {
    const request = Object.assign(Object.create(app.request), { headers: req.headers, socket: req.socket });
    req.clientIp = request.ip;
    const { origin } = req.headers;
    if (origin === undefined || socketOrigins.includes(origin)) return next();
    if (!isSameOrigin(request)) return next(new Error('来源不允许'));
    next();
  });
}

module.exports = { socketOrigins, isSameOrigin, setupTransport };
