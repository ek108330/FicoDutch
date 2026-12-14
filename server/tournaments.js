const { manualDiagnosticsAccountId } = require("../shared/manualDiagnostics.ts");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { uuidPattern } = require("./accounts");
const { profileRoom } = require("./friends");
const { createReadCache } = require("./readCache");
const { createTournamentStore, TournamentError } = require("./tournamentStore");
const { firstNewWeek, phaseNames, tournamentWeek } = require("./tournamentRules");

function isPublic(options, now = Date.now()) {
  return options?.publicFrom !== undefined && now >= options.publicFrom;
}

function canPlayTournament(options, id, now = Date.now()) {
  return !!id && (isPublic(options, now) || !!options?.ids.has(id));
}

function tournamentOptions(env = process.env) {
  const isolated = env.FICODUTCH_PRIVATE_TOURNAMENTS === "1";
  const linkKey = (env.TOURNAMENT_PILOT_LINK_KEY?.length ?? 0) >= 32 ? env.TOURNAMENT_PILOT_LINK_KEY : undefined;
  const offlineEdition = isolated && linkKey ? env.TOURNAMENT_PILOT_EDITION : undefined;
  if (offlineEdition && !/^essai-[a-z0-9-]{1,24}$/.test(offlineEdition)) throw new Error("Édition hors ligne invalide.");
  const handles = isolated ? [] : [...new Set((env.TOURNAMENT_PREVIEW_HANDLES ?? env.TOURNAMENT_PREVIEW_HANDLE ?? "")
    .split(",").map((handle) => handle.trim().toLowerCase()).filter(Boolean))];
  const publicFrom = !isolated && env.TOURNAMENT_PUBLIC_FROM ? Date.parse(env.TOURNAMENT_PUBLIC_FROM) : undefined;
  if (publicFrom !== undefined && (!Number.isFinite(publicFrom) || publicFrom !== tournamentWeek(publicFrom).boundaries[0])) {
    throw new Error("L’ouverture publique du tournoi doit correspondre à un lundi à minuit, heure de Paris.");
  }
  const offlinePublicFrom = !isolated && env.TOURNAMENT_OFFLINE_PUBLIC_FROM
    ? Date.parse(env.TOURNAMENT_OFFLINE_PUBLIC_FROM) : undefined;
  const offlineKey = (env.TOURNAMENT_OFFLINE_KEY?.length ?? 0) >= 32 ? env.TOURNAMENT_OFFLINE_KEY : undefined;
  if (offlinePublicFrom !== undefined && (publicFrom === undefined || !Number.isFinite(offlinePublicFrom) ||
      offlinePublicFrom < publicFrom || offlinePublicFrom !== tournamentWeek(offlinePublicFrom).boundaries[0] || !offlineKey)) {
    throw new Error("L’ouverture du tournoi hors ligne requiert une clé de signature et un lundi à minuit après l’ouverture publique.");
  }
  if (!isolated && !handles.length && publicFrom === undefined) return null;
  const edition = isolated ? undefined : env.TOURNAMENT_PREVIEW_EDITION?.trim();
  const phase = Number(env.TOURNAMENT_PREVIEW_PHASE ?? "1");
  if (edition && (!/^essai-[a-z0-9-]{1,14}$/.test(edition) || ![1, 2, 3, 4].includes(phase))) {
    throw new Error("Configuration de l’édition d’essai invalide.");
  }
  const ids = new Set();
  let database;
  if (isolated) {
    const url = env.TOURNAMENT_DATABASE_URL;
    const local = env.RENDER_EXTERNAL_URL ? undefined : env.FICODUTCH_TOURNAMENT_LOCAL_DB;
    if ((!url && !local) || (url && url === env.DATABASE_URL) || (local && local !== "memory://" && local === env.FICODUTCH_LOCAL_DB)) {
      throw new Error("Le service de tournoi doit utiliser une base d’essai indépendante.");
    }
    database = { url: url || "", local: local || "" };
    for (const id of (env.TOURNAMENT_ALLOWED_ACCOUNT_IDS ?? "").split(",").map((id) => id.trim().toLowerCase()).filter(Boolean)) {
      if (!uuidPattern.test(id)) throw new Error("Identifiants de tournoi invalides.");
      ids.add(id);
    }
  }
  let config;
  try { config = env.TOURNAMENT_CONFIG ? JSON.parse(env.TOURNAMENT_CONFIG) : { default: {} }; }
  catch { config = null; }
  return {
    database, ids, handles, publicFrom, preview: edition ? { id: edition, phase: phase - 1 } : undefined,
    offlineKey: isolated || offlinePublicFrom !== undefined ? offlineKey : undefined,
    offlinePublicFrom, offlineEdition, linkKey,
    schedule: (id) => config?.weeks?.[id] ?? config?.default,
  };
}

async function findTournamentPreviewAccounts(db, handles) {
  const { rows } = await db.query("SELECT id FROM accounts WHERE NOT is_demo_bot AND lower(handle) = ANY($1::text[])", [handles]);
  return rows.map(({ id }) => id);
}

async function mountTournaments(app, io, db, options, { readAccount, acceptsOrigin, inClassic, onRewards, onRatings }) {
  await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
  const allowedId = (id) => canPlayTournament(options, id);
  const isAllowed = (account) => !!account && allowedId(account.id);
  const calendarRoom = "tournament:calendar";
  const hidden = (_request, response) => response.status(404).json({ error: "Cette page est indisponible." });
  const pendingAvailability = new Map();
  const pendingLocalReceipts = new Map();
  const cachedTotals = createReadCache({ maxEntries: 1, ttlMs: 30_000 });
  let timer;
  let scanning = false;
  let scanAgain = false;
  let transitioning = false;

  function push(accountId, event, data) {
    if (allowedId(accountId)) io.to(profileRoom(accountId)).emit(event, data);
  }

  function onUpdate(accountId, id, status) {
    if (status === "normal") cachedTotals.clear();
    if (accountId && id) {
      void store.readActive(accountId).then((view) => {
        push(accountId, "tournament:round", view ?? { id, status: status ?? "closed" });
      }).catch((error) => console.error("Projection de tournoi indisponible", error.code ?? error.name));
    }
    if (!accountId && options.publicFrom !== undefined) io.to(calendarRoom).emit("tournament:changed");
    else if (accountId && status && isPublic(options)) push(accountId, "tournament:changed");
    else if (status || !accountId) {
      for (const id of options.ids) push(id, "tournament:changed");
    }
    schedule();
  }

  const store = createTournamentStore(db, { schedule: options.schedule, preview: options.preview, publicFrom: options.publicFrom,
    newCalendarFrom: firstNewWeek, allowedId, canSeeTrial: (id) => options.ids.has(id), offlineKey: options.offlineKey,
    offlineEdition: options.offlineEdition, offlinePublicFrom: options.offlinePublicFrom,
    hasLocalIntake: (deadline) => [...pendingLocalReceipts.values()].some((at) => at < deadline),
    onRewards, onUpdate, onRatings });
  const week = await store.recover();
  if (options.preview && week) console.info(`Tournoi d’essai ${week.id} · ${phaseNames[week.phase] ?? "Clos"} · ${week.status}`);
  if (options.offlineEdition && week) console.info(`Essai Android ${week.id} · ${phaseNames[week.phase] ?? "Clos"} · ${week.status}`);

  function schedule() {
    clearTimeout(timer);
    if (scanning) {
      scanAgain = true;
      return;
    }
    timer = setTimeout(scan, 0).unref();
  }

  async function scan() {
    scanning = true;
    try {
      const attempts = await store.due();
      const now = Date.now();
      for (const { id, account_id: accountId, due_at: dueAt } of attempts) {
        if (dueAt === null || Number(dueAt) <= now) await store.updateAttempt(id, accountId, null, "tick");
      }
      const [next] = await store.due();
      if (next) timer = setTimeout(scan, Math.min(2_147_483_647, Math.max(12, Number(next.due_at) - Date.now()))).unref();
    } catch (error) {
      console.error("Horloge des tournois indisponible", error.code ?? error.name);
      timer = setTimeout(scan, 1_000).unref();
    } finally {
      scanning = false;
      if (scanAgain) {
        scanAgain = false;
        schedule();
      }
    }
  }

  setInterval(async () => {
    if (transitioning) return;
    transitioning = true;
    try { await store.recoverLocal(); await store.advance(); }
    catch (error) { console.error("Transition des tournois différée", error.code ?? error.name); }
    finally { transitioning = false; }
  }, 4_000).unref();
  schedule();

  function route(handler, localReceipt = false) {
    return async (request, response, next) => {
      const receivedAt = Date.now();
      response.set("Cache-Control", "no-store");
      if (request.method !== "GET" && (!request.headers.origin || !acceptsOrigin(request.headers.origin))) return hidden(request, response);
      if (localReceipt && options.offlineKey) pendingLocalReceipts.set(request, receivedAt);
      try {
        const session = await readAccount(request.headers);
        if (!isAllowed(session?.account)) return hidden(request, response);
        const answer = await handler(session.account, request, receivedAt);
        response.json(answer ?? {});
      } catch (error) {
        if (error instanceof TournamentError) response.status(error.status).json({ error: error.message });
        else next(error);
      } finally { if (localReceipt) pendingLocalReceipts.delete(request); }
    };
  }

  if (process.env.SERVE_CLIENT === "1") app.get("/tournoi", async (request, response) => {
    response.set("Cache-Control", "no-store");
    const session = await readAccount(request.headers);
    if (!isAllowed(session?.account)) return hidden(request, response);
    response.sendFile(join(__dirname, "../client/dist/index.html"));
  });
  app.get("/api/tournament", async (request, response, next) => {
    response.set("Cache-Control", "no-store");
    const session = await readAccount(request.headers);
    if (isAllowed(session?.account)) {
      try { return response.json(await store.overview(session.account)); }
      catch (error) { return next(error); }
    }
    if (options.publicFrom === undefined) return hidden(request, response);
    const now = Date.now();
    const calendar = tournamentWeek(now, true);
    const beforeOpening = now < options.publicFrom;
    const sunday = !beforeOpening && now >= calendar.boundaries[3];
    return response.json({ now, week: null, nextStartsAt: beforeOpening ? options.publicFrom : sunday ? calendar.nextStartsAt : undefined,
      refreshAt: beforeOpening ? options.publicFrom : sunday ? calendar.nextStartsAt : calendar.boundaries[3] });
  });
  app.post("/api/tournament/start", route((account) => {
    if (inClassic(account.id)) throw new TournamentError("Quitte ton Hub avant de lancer une manche de tournoi.");
    return store.start(account);
  }));
  app.post("/api/tournament/local/prepare", route((account, request) => {
    if (inClassic(account.id)) throw new TournamentError("Quitte ton Hub avant de préparer une manche de tournoi.");
    return store.prepareLocal(account, request.body?.device, request.body?.version);
  }));
  app.post("/api/tournament/local/result", route((account, request, receivedAt) => store.receiveLocal(account, request.body, receivedAt), true));
  app.get("/api/tournament/attempt/:id", route((account, request) => {
    if (!uuidPattern.test(request.params.id)) throw new TournamentError("Cette manche est indisponible.", 404);
    return store.attempt(request.params.id, account.id);
  }));
  app.post("/api/tournament/attempt/:id/abandon", route(async (account, request) => {
    if (!uuidPattern.test(request.params.id)) throw new TournamentError("Cette manche est indisponible.", 404);
    await store.updateAttempt(request.params.id, account.id, null, "abandon");
  }));
  app.post("/api/tournament/withdraw", route((account, request) => store.withdraw(account, request.body)));
  app.post("/api/tournament/seen", route((account, request) => store.seen(account, request.body?.events)));

  function sessionAccount(socket) {
    const session = socket.data.session;
    if (session?.expiresAt > Date.now() && isAllowed(session.account)) return session.account;
  }

  function availability(accountId) {
    const previous = pendingAvailability.get(accountId) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(() => {
      const online = [...io.sockets.adapter.rooms.get(profileRoom(accountId)) ?? []].some((id) => {
        const peer = io.sockets.sockets.get(id);
        return peer?.connected && sessionAccount(peer)?.id === accountId;
      });
      return store.resume(accountId, online);
    });
    pendingAvailability.set(accountId, task);
    return task.finally(() => {
      if (pendingAvailability.get(accountId) === task) pendingAvailability.delete(accountId);
    });
  }

  io.on("connection", (socket) => {
    const account = sessionAccount(socket);
    if (socket.data.session?.account && options.publicFrom !== undefined) socket.join(calendarRoom);
    socket.on("tournament:watch", async (acknowledge) => {
      if (typeof acknowledge !== "function") return;
      const current = sessionAccount(socket);
      if (!current) return acknowledge(null);
      try { acknowledge(await availability(current.id) ?? null); }
      catch { acknowledge(null); }
    });
    socket.on("tournament:pause", async (payload, acknowledge) => {
      if (typeof acknowledge !== "function") return;
      const current = sessionAccount(socket);
      if (!current || typeof payload?.id !== "string" || !uuidPattern.test(payload.id) ||
        typeof payload.paused !== "boolean") return acknowledge(false);
      try { acknowledge(!!(await store.updateAttempt(payload.id, current.id, null, payload.paused ? "pause" : "unpause"))?.accepted); }
      catch { acknowledge(false); }
    });
    let lastReport = -Infinity;
    socket.on("tournament:card-blocked", async (payload, acknowledge) => {
      if (typeof acknowledge !== "function") return;
      const current = sessionAccount(socket);
      if (current?.id !== manualDiagnosticsAccountId || typeof payload?.hubId !== "string" ||
        !uuidPattern.test(payload.hubId) || Date.now() - lastReport < 3000) return acknowledge(false);
      lastReport = Date.now();
      try {
        const round = await store.readActive(current.id);
        const local = !round && await store.hasLocalPermit(payload.hubId, current.id);
        if (!local && round?.id !== payload.hubId) return acknowledge(false);
        console.info("[tournament:card-blocked]", JSON.stringify({
          id: payload.hubId, local, version: round?.version,
          turn: round?.view.turn?.number ?? (Number.isSafeInteger(payload.turn) ? payload.turn : undefined),
        }));
        acknowledge(true);
      } catch { acknowledge(false); }
    });
    socket.on("tournament:action", async (payload, acknowledge) => {
      const current = sessionAccount(socket);
      const respond = typeof acknowledge === "function" ? acknowledge : () => {};
      if (!current || typeof payload?.id !== "string" || !uuidPattern.test(payload.id) ||
        !["memorize", "memorization-ready", "turn-action"].includes(payload.command?.type)) return respond(false);
      try { respond(!!(await store.updateAttempt(payload.id, current.id, payload.command, "action"))?.accepted); }
      catch (error) {
        if (!(error instanceof TournamentError)) console.error("Action de tournoi non validée", error.code ?? error.name);
        respond(false);
      }
    });
    if (!account) return;
    void availability(account.id).catch(() => {});
    socket.on("disconnect", () => void availability(account.id).catch(() => {}));
  });
  async function profileStats(profile) {
    const stats = await store.classicStats(profile.id);
    if (!stats) return profile;
    return { ...profile, rounds: profile.rounds + stats.rounds, roundWins: profile.roundWins + stats.wins,
      scoreSum: profile.scoreSum + Number(stats.score_sum),
      bestScore: profile.bestScore == null ? stats.best_score : Math.min(profile.bestScore, stats.best_score),
      dutch: profile.dutch + stats.dutch, dutchWon: profile.dutchWon + stats.dutch_won,
      reactions: profile.reactions + stats.reactions, penalties: profile.penalties + stats.penalties, exchanges: profile.exchanges + stats.exchanges };
  }

  return { isAllowed, store, profileStats, totals: () => cachedTotals.get("totals", store.roundTotals) };
}

module.exports = { tournamentOptions, canPlayTournament, findTournamentPreviewAccounts, mountTournaments };
