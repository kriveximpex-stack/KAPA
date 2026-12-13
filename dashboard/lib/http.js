'use strict';
const error = (status, message) => Object.assign(new Error(message), { status });
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function readJSONBody(req, limit = 64 * 1024) {
  if ((req.headers['content-type'] || '').split(';')[0] !== 'application/json') throw error(415, 'Use application/json.');
  if (Number(req.headers['content-length'] || 0) > limit) throw error(413, 'Request is too large.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw error(413, 'Request is too large.');
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw error(400, 'Invalid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error(400, 'Expected a JSON object.');
  return value;
}
module.exports = { error, json, readJSONBody };
