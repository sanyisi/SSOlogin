function cleanIp(value) {
  if (!value) return '';
  let ip = String(value).trim();
  if (!ip) return '';

  if (ip.includes(',')) {
    ip = ip.split(',')[0].trim();
  }

  ip = ip.replace(/^::ffff:/, '');

  // Remove brackets from IPv6 literals like [2001:db8::1]
  if (ip.startsWith('[') && ip.includes(']')) {
    ip = ip.slice(1, ip.indexOf(']'));
  }

  // Remove IPv4 port suffix like 1.2.3.4:12345
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(ip)) {
    ip = ip.replace(/:\d+$/, '');
  }

  return ip || '';
}

function getClientIp(req) {
  const candidates = [
    req.headers?.['cf-connecting-ip'],
    req.headers?.['x-real-ip'],
    req.headers?.['x-forwarded-for'],
    req.headers?.['x-client-ip'],
    req.ip,
    req.socket?.remoteAddress,
    req.connection?.remoteAddress
  ];

  for (const candidate of candidates) {
    const ip = cleanIp(candidate);
    if (ip) return ip;
  }

  return 'unknown';
}

module.exports = { getClientIp, cleanIp };
