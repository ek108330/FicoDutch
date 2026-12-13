const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const { openDatabase } = require("./database");
const { migrateAvatars, purgeLegacyAvatarPhotos, readAvatar, savePixelAvatar } = require("./pixelAvatars");
const { avatarLength, decodeAvatar, encodeAvatar, generatePixelAvatar, pixelPalette } = require("../shared/pixelAvatar.ts");

test("la palette conserve ses indices et le tirage structuré produit des grilles valides", () => {
  assert.equal(pixelPalette.length, 21);
  assert.deepEqual(pixelPalette.at(-1), ["Bleu pétrole", "#155E75"]);
  assert.deepEqual(decodeAvatar(encodeAvatar(new Uint8Array(avatarLength).fill(20))), new Uint8Array(avatarLength).fill(20));
  assert.equal(decodeAvatar(encodeAvatar(new Uint8Array(avatarLength).fill(21))), undefined);
  assert.equal(decodeAvatar(encodeAvatar(new Uint8Array(avatarLength)), 2), undefined);
  const colors = new Set();
  const patterns = new Set();
  for (let index = 0; index < 150; index++) {
    const pixels = generatePixelAvatar(`avatar-${index}`);
    const encoded = encodeAvatar(pixels);
    assert.deepEqual(decodeAvatar(encoded), pixels);
    assert.equal(pixels.length, 144);
    const count = new Set(pixels).size;
    assert(count >= 2 && count <= 4);
    colors.add(count);
    patterns.add(encoded);
  }
  assert.deepEqual([...colors].sort(), [2, 3, 4]);
  assert(patterns.size > 70);
});

test("la migration garde les modifications, refuse l’écrasement et contrôle la purge des photos", async (t) => {
  const db = await openDatabase({ url: "", local: "memory://" });
  t.after(() => db.close());
  const owner = randomUUID();
  const other = randomUUID();
  await db.query("INSERT INTO accounts (id, handle, display_name, password_hash) VALUES ($1,'PixArt','PixArt','test'), ($2,'Autre','Autre','test')", [owner, other]);
  await db.migrate("ALTER TABLE accounts ADD COLUMN avatar_photo bytea, ADD COLUMN avatar_photo_id uuid");
  await db.query("UPDATE accounts SET avatar_photo = $2, avatar_photo_id = $3 WHERE id = $1", [owner, Buffer.from([1]), randomUUID()]);
  await assert.rejects(purgeLegacyAvatarPhotos(db), /couverture Pixel Art incomplète/);
  await migrateAvatars(db);
  const first = await readAvatar(db, owner);
  const operation = randomUUID();
  const pixels = encodeAvatar(new Uint8Array(144).fill(20));
  const current = await savePixelAvatar(db, owner, first.revision, 1, pixels, operation);
  assert.equal(current.avatar.revision, "2");
  assert.equal((await savePixelAvatar(db, owner, first.revision, 1, pixels, operation)).status, 200);
  assert.equal((await savePixelAvatar(db, owner, first.revision, 1, first.pixels, randomUUID())).status, 412);
  await migrateAvatars(db);
  assert.deepEqual(await readAvatar(db, owner), current.avatar);
  assert.deepEqual(await purgeLegacyAvatarPhotos(db), { comptes: 2, photos: 1, references: 1 });
  assert.equal(await purgeLegacyAvatarPhotos(db), undefined);
  assert.deepEqual(await readAvatar(db, owner), current.avatar);
  assert.equal((await db.query("SELECT handle FROM accounts WHERE id=$1", [other])).rows[0].handle, "Autre");
});
