function createReadCache({ ttlMs, maxEntries, expiresAt = () => Infinity, now = Date.now }) {
  const entries = new Map();

  function get(key, load) {
    const previous = entries.get(key);
    if (previous && previous.until > now()) {
      entries.delete(key);
      entries.set(key, previous);
      return previous.result;
    }

    const entry = { until: Infinity };
    entry.result = Promise.resolve().then(load).then((value) => {
      entry.until = Math.min(now() + ttlMs, expiresAt(value));
      return value;
    }).catch((error) => {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    });
    entries.delete(key);
    entries.set(key, entry);
    if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    return entry.result;
  }

  return { get, delete: (key) => entries.delete(key), clear: () => entries.clear() };
}

module.exports = { createReadCache };
