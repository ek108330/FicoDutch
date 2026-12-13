// Small Fast Counter PRNG. The seed is issued by the server, using its CSPRNG.
export function seededRandom(seed: string, stream = 0) {
  let a = Number.parseInt(seed.slice(0, 8), 16);
  let b = Number.parseInt(seed.slice(8, 16), 16);
  let c = Number.parseInt(seed.slice(16, 24), 16) ^ stream;
  let d = Number.parseInt(seed.slice(24, 32), 16);
  function next() {
    const value = (a + b + d++) | 0;
    a = b ^ b >>> 9;
    b = c + (c << 3) | 0;
    c = ((c << 21 | c >>> 11) + value) | 0;
    return (value >>> 0) / 2 ** 32;
  }
  for (let i = 0; i < 15; i++) next();
  return next;
}
