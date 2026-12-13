function hex_(bytes) { return bytes.map(function(b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join(''); }
function verifiedMessage_(event) {
  var raw = event && event.postData && event.postData.contents;
  // Hard ceiling for chunked Drive transfers; each operation enforces its own smaller maxBytes.
  if (!raw || raw.length > 8000000) throw new Error('UNAUTHORIZED');
  var envelope = JSON.parse(raw), secret = PropertiesService.getScriptProperties().getProperty('GATEWAY_SECRET');
  if (!secret || secret.length < 32 || typeof envelope.message !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.signature)) throw new Error('UNAUTHORIZED');
  var expected = hex_(Utilities.computeHmacSha256Signature(envelope.message, secret, Utilities.Charset.UTF_8));
  var diff = 0;
  for (var i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ envelope.signature.charCodeAt(i);
  if (diff) throw new Error('UNAUTHORIZED');
  var message = JSON.parse(envelope.message), age = Date.now() - message.timestamp;
  if (!Number.isFinite(age) || age < -30000 || age > 120000 || !/^[a-f0-9-]{36}$/.test(message.nonce)) throw new Error('UNAUTHORIZED');
  message.size = envelope.message.length;
  return message;
}
function consumeNonce_(nonce) {
  // Called under the same script lock as the business operation. Properties persist across executions.
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), now = Date.now(), count = 0;
  Object.keys(all).filter(function(k) { return k.indexOf('nonce:') === 0; }).forEach(function(k) {
    if (Number(all[k]) < now) props.deleteProperty(k); else count++;
  });
  if (props.getProperty('nonce:' + nonce)) throw new Error('UNAUTHORIZED');
  if (count >= 1000) throw new Error('BUSY');
  props.setProperty('nonce:' + nonce, String(now + 180000));
}
function requireAdmin_(actor) {
  var emails = (PropertiesService.getScriptProperties().getProperty('ADMIN_EMAILS') || '').toLowerCase().split(',').map(function(s) { return s.trim(); }).filter(Boolean);
  if (!actor || typeof actor.sub !== 'string' || !actor.sub || typeof actor.email !== 'string' || emails.indexOf(actor.email.toLowerCase()) < 0) throw new Error('UNAUTHORIZED');
}
