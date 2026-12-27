import crypto from 'node:crypto';

const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/(.{76})/g, '$1\r\n');
const encWord = (s0) => {
  const s = String(s0).replace(/[\r\n]+/g, ' ');
  return (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
};

/** Construit un message RFC 822 (multipart/mixed ⊃ multipart/alternative) — utilisé par le transport « fichier ». */
export function buildEml({ from, to, subject, text, html, attachments = [], date = new Date() }) {
  const mixed = `=_mixed_${crypto.randomBytes(8).toString('hex')}`;
  const alt = `=_alt_${crypto.randomBytes(8).toString('hex')}`;
  const lines = [
    `From: ${String(from || 'agent@localhost').replace(/[\r\n]+/g, ' ')}`,
    `To: ${[].concat(to).join(', ').replace(/[\r\n]+/g, ' ')}`,
    `Subject: ${encWord(subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@candidature.local>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    '',
    `--${mixed}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    '',
    `--${alt}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(text ?? ''),
  ];
  if (html) lines.push(`--${alt}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(html));
  lines.push(`--${alt}--`);
  for (const a of attachments) {
    lines.push(`--${mixed}`, `Content-Type: ${a.contentType}; name="${encWord(a.name)}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${encWord(a.name)}"`, '', b64(a.content));
  }
  lines.push(`--${mixed}--`, '');
  return lines.join('\r\n');
}
