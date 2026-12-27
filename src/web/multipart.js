import express from 'express';

/** Analyse minimale d'un corps multipart/form-data (champs texte + fichiers) : suffisant pour envoyer un CV ou un modèle de lettre. */
export function parseMultipart(buf, boundary) {
  const fields = {};
  const files = [];
  const delim = Buffer.from(`--${boundary}`);
  let pos = buf.indexOf(delim);
  while (pos >= 0) {
    const next = buf.indexOf(delim, pos + delim.length);
    if (next < 0) break;
    const part = buf.subarray(pos + delim.length + 2, next - 2); // saute \r\n après la borne et \r\n avant la suivante
    const headEnd = part.indexOf('\r\n\r\n');
    if (headEnd > 0) {
      const head = part.subarray(0, headEnd).toString('utf8');
      const data = part.subarray(headEnd + 4);
      const name = /name="([^"]*)"/i.exec(head)?.[1];
      const filename = /filename="([^"]*)"/i.exec(head)?.[1];
      if (name !== undefined) {
        if (filename !== undefined) {
          if (filename) files.push({ name, filename, data: Buffer.from(data) });
        } else fields[name] = data.toString('utf8');
      }
    }
    pos = next;
  }
  return { fields, files };
}

/** Middleware : lit les formulaires multipart (limite 12 Mo) et expose `req.body` (champs) et `req.files`. */
export function multipartMiddleware() {
  const raw = express.raw({ type: 'multipart/form-data', limit: '12mb' });
  return (req, res, next) => {
    if (!/^multipart\/form-data/i.test(req.headers['content-type'] ?? '')) return next();
    raw(req, res, (err) => {
      if (err) return res.status(413).send('Fichier trop volumineux (12 Mo au plus)');
      const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(req.headers['content-type'])?.slice(1).find(Boolean);
      if (!boundary || !Buffer.isBuffer(req.body)) return res.status(400).send('Formulaire invalide');
      const { fields, files } = parseMultipart(req.body, boundary);
      req.body = fields;
      req.files = files;
      next();
    });
  };
}
