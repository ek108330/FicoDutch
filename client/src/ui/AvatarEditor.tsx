import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { ArrowDownUp, ArrowLeftRight, Dices, Eraser, PaintBucket, Pencil, Pipette, Redo2, Undo2 } from "lucide-react";
import { avatarSide, decodeAvatar, encodeAvatar, generatePixelAvatar, pixelPalette } from "../../../shared/pixelAvatar";
import type { Account } from "../../../shared/statistics";
import { chooseAvatar, queueAvatar, useOwnAvatar } from "../network/offlineAvatars";
import { socket } from "../network/socket";
import { PixelAvatarImage } from "./PixelAvatarImage";
import { drawLine, drawPixel, type AvatarTool } from "./avatarDrawing";

export type AvatarLeaveGuard = (resume: () => void) => boolean;
type Props = { account: Account; guardRef: RefObject<AvatarLeaveGuard | null>; onSync: () => void };
const canvasSize = 360;
const last = avatarSide - 1;
const tools = [
  ["brush", Pencil, "Pinceau"], ["fill", PaintBucket, "Remplir"], ["picker", Pipette, "Pipette"], ["erase", Eraser, "Gomme"],
] as const;

function paintBoard(canvas: HTMLCanvasElement, pixels: Uint8Array, cell?: number) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const size = canvas.width / avatarSide;
  pixels.forEach((value, index) => {
    context.fillStyle = pixelPalette[value][1];
    context.fillRect(index % avatarSide * size, Math.floor(index / avatarSide) * size, size, size);
  });
  context.beginPath();
  for (let index = 1; index < avatarSide; index++) {
    const position = index * size;
    context.moveTo(position, 0); context.lineTo(position, canvas.height);
    context.moveTo(0, position); context.lineTo(canvas.width, position);
  }
  context.lineWidth = 2;
  context.strokeStyle = "#0008";
  context.stroke();
  context.save();
  context.translate(1, 1);
  context.lineWidth = 1;
  context.strokeStyle = "#fff8";
  context.stroke();
  context.restore();
  if (cell === undefined) return;
  const x = cell % avatarSide * size;
  const y = Math.floor(cell / avatarSide) * size;
  context.lineWidth = 4;
  context.strokeStyle = "#111";
  context.strokeRect(x + 3, y + 3, size - 6, size - 6);
  context.lineWidth = 2;
  context.strokeStyle = "#fff";
  context.strokeRect(x + 3, y + 3, size - 6, size - 6);
}

function getCell(canvas: HTMLCanvasElement, event: { clientX: number; clientY: number }) {
  const rect = canvas.getBoundingClientRect();
  const column = Math.floor(((event.clientX - rect.left) / rect.width) * avatarSide);
  const row = Math.floor(((event.clientY - rect.top) / rect.height) * avatarSide);
  if (column < 0 || column > last || row < 0 || row > last) return undefined;
  return row * avatarSide + column;
}

function defaultBackground(pixels: Uint8Array) {
  const counts = Array<number>(pixelPalette.length).fill(0);
  pixels.forEach((color) => { counts[color]++; });
  return counts.indexOf(Math.max(...counts));
}

export default function AvatarEditor({ account, guardRef, onSync }: Props) {
  const record = useOwnAvatar(account.id);
  const saved = record?.pending?.avatar ?? record?.server ?? account.pixelAvatar;
  const original = useMemo(() => decodeAvatar(saved?.pixels, saved?.palette), [saved]);
  const board = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<{ pointer: number; before: Uint8Array; drawing: Uint8Array; previous?: number }>(null);
  const [draft, setDraft] = useState<Uint8Array>();
  const [past, setPast] = useState<Uint8Array[]>([]);
  const [future, setFuture] = useState<Uint8Array[]>([]);
  const [tool, setTool] = useState<AvatarTool>("brush");
  const [color, setColor] = useState(13);
  const [background, setBackground] = useState<number>();
  const [horizontal, setHorizontal] = useState(false);
  const [vertical, setVertical] = useState(false);
  const [focus, setFocus] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [continuation, setContinuation] = useState<(() => void) | null>(null);
  const pixels = draft ?? original;
  const encoded = useMemo(() => pixels && encodeAvatar(pixels), [pixels]);
  const dirty = Boolean(encoded && saved?.pixels !== encoded);

  useEffect(() => {
    if (board.current && pixels) paintBoard(board.current, pixels, focus);
  }, [focus, pixels]);

  useEffect(() => {
    const moderated = (id: string) => { if (account.id === id) setNotice("Ton avatar a été remplacé par la modération."); };
    socket.on("avatar:moderated", moderated);
    return () => { socket.off("avatar:moderated", moderated); };
  }, [account.id]);

  useEffect(() => {
    const intercept: AvatarLeaveGuard = (resume) => {
      if (!dirty) return false;
      setContinuation(() => resume);
      return true;
    };
    guardRef.current = intercept;
    return () => { if (guardRef.current === intercept) guardRef.current = null; };
  }, [dirty, guardRef]);

  function commit(before: Uint8Array, drawing: Uint8Array) {
    if (before.some((value, index) => value !== drawing[index])) {
      setPast((history) => [...history.slice(-39), before]);
      setFuture([]);
      setDraft(drawing);
      setNotice("");
    }
  }

  function apply(drawing: Uint8Array, cell: number) {
    const ink = tool === "erase" ? background ?? (original ? defaultBackground(original) : 0) : color;
    drawPixel(drawing, cell, ink, horizontal, vertical, tool === "fill");
  }

  function begin(event: PointerEvent<HTMLCanvasElement>) {
    if (!pixels || !event.isPrimary || event.button !== 0 || saving) return;
    const cell = getCell(event.currentTarget, event);
    if (cell === undefined) return;
    event.preventDefault();
    if (tool === "picker") { setColor(pixels[cell]); setTool("brush"); return; }
    const drawing = pixels.slice();
    apply(drawing, cell);
    if (tool === "fill") { commit(pixels, drawing); return; }
    gesture.current = { pointer: event.pointerId, before: pixels, drawing, previous: cell };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraft(drawing.slice());
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointer) return;
    const samples = event.nativeEvent.getCoalescedEvents?.();
    for (const sample of samples?.length ? samples : [event]) {
      const cell = getCell(event.currentTarget, sample);
      if (cell !== undefined) drawLine(current.previous ?? cell, cell, (pixel) => apply(current.drawing, pixel));
      current.previous = cell;
    }
    setDraft(current.drawing.slice());
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointer) return;
    gesture.current = null;
    commit(current.before, current.drawing);
  }

  function keyDraw(event: KeyboardEvent<HTMLCanvasElement>) {
    if (!pixels || saving) return;
    const index = focus ?? 0;
    const x = index % avatarSide;
    const y = Math.floor(index / avatarSide);
    const steps: Record<string, number> = { ArrowLeft: x ? -1 : 0, ArrowRight: x < last ? 1 : 0,
      ArrowUp: y ? -avatarSide : 0, ArrowDown: y < last ? avatarSide : 0 };
    if (Object.hasOwn(steps, event.key)) setFocus(index + steps[event.key]);
    else if (event.key === " " || event.key === "Enter") {
      if (tool === "picker") { setColor(pixels[index]); setTool("brush"); }
      else { const drawing = pixels.slice(); apply(drawing, index); commit(pixels, drawing); }
    } else return;
    event.preventDefault();
  }

  function undo() {
    if (!pixels || !past.length) return;
    setDraft(past.at(-1));
    setPast(past.slice(0, -1));
    setFuture([...future, pixels]);
  }

  function redo() {
    if (!pixels || !future.length) return;
    setDraft(future.at(-1));
    setFuture(future.slice(0, -1));
    setPast([...past, pixels]);
  }

  function discard() { setDraft(undefined); setPast([]); setFuture([]); }

  async function save(resume?: () => void) {
    if (!pixels || !saved || !dirty || saving) return;
    setSaving(true); setError("");
    try {
      await queueAvatar(account.id, pixels, saved);
      discard();
      setNotice("Avatar enregistré.");
      setContinuation(null);
      onSync();
      if (resume) { guardRef.current = null; resume(); }
    } catch { setError("Impossible d’enregistrer l’avatar sur cet appareil."); }
    finally { setSaving(false); }
  }

  async function resolveConflict(keepLocal: boolean) {
    if (saving) return;
    setSaving(true); setError("");
    try { await chooseAvatar(account.id, keepLocal); if (keepLocal) onSync(); }
    catch { setError("Impossible d’enregistrer ce choix sur cet appareil."); }
    finally { setSaving(false); }
  }

  if (!saved || !pixels || !encoded) return <section className="account-pixel-editor" aria-label="Éditeur d’avatar">
    <h2>Avatar</h2><p role="status">L’avatar sera disponible après la première connexion de ce compte.</p>
  </section>;
  return <section className="account-pixel-editor" aria-label="Éditeur d’avatar">
    <div className="pixel-editor-heading"><h2>Avatar</h2>{dirty && <span>Modifié</span>}</div>
    <div className="pixel-editor-preview"><div>
      <PixelAvatarImage avatar={{ ...saved, pixels: encoded }} label="Aperçu de l’avatar" />
      <PixelAvatarImage avatar={{ ...saved, pixels: encoded }} label="Aperçu à la taille du jeu" />
    </div><span>Aperçu</span></div>
    <canvas className="pixel-board" ref={board} width={canvasSize} height={canvasSize} tabIndex={0}
      aria-label="Grille de dessin 12 par 12" aria-describedby="pixel-board-help"
      onPointerDown={begin} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={keyDraw} onFocus={() => setFocus(0)} onBlur={() => setFocus(undefined)} />
    <span id="pixel-board-help" className="pixel-board-help">Au clavier, déplace le curseur avec les flèches et applique l’outil avec Espace.</span>
    <div className="pixel-palette"><div><strong>Palette</strong><span>{pixelPalette[color][0]}</span></div>
      <div className="pixel-swatches" role="group" aria-label="Palette de 21 couleurs">
        {pixelPalette.map(([name, value], index) => <button key={name} type="button" aria-label={name}
          aria-pressed={color === index} title={name} onClick={() => setColor(index)} style={{ backgroundColor: value }}>
          {color === index && <span aria-hidden="true">✓</span>}
        </button>)}
      </div>
    </div>
    <div className="pixel-tools" role="group" aria-label="Outils de dessin">
      {tools.map(([key, Icon, label]) => <button key={key} type="button" aria-pressed={tool === key} onClick={() => setTool(key)}>
        <Icon size={16} aria-hidden="true" />{label}
      </button>)}
      <button type="button" onClick={undo} aria-label="Annuler le trait" disabled={!past.length}><Undo2 size={16} aria-hidden="true" />Annuler</button>
      <button type="button" onClick={redo} aria-label="Rétablir le trait" disabled={!future.length}><Redo2 size={16} aria-hidden="true" />Rétablir</button>
    </div>
    <div className="pixel-options" role="group" aria-label="Symétries et génération">
      <button type="button" aria-pressed={horizontal} onClick={() => setHorizontal(!horizontal)}><ArrowDownUp size={15} aria-hidden="true" />Horizontale</button>
      <button type="button" aria-pressed={vertical} onClick={() => setVertical(!vertical)}><ArrowLeftRight size={15} aria-hidden="true" />Verticale</button>
      <button type="button" onClick={() => commit(pixels, generatePixelAvatar(crypto.randomUUID()))}><Dices size={16} aria-hidden="true" />Aléatoire</button>
    </div>
    {tool === "erase" && <div className="pixel-eraser"><span>Fond de la gomme · {pixelPalette[background ?? (original ? defaultBackground(original) : 0)][0]}</span>
      <button type="button" onClick={() => setBackground(color)}>Utiliser la couleur sélectionnée</button></div>}
    <div className="pixel-actions"><button type="button" disabled={!dirty || saving} onClick={discard}>Annuler</button>
      <button className="pixel-save" type="button" disabled={!dirty || saving} onClick={() => void save()}>Enregistrer</button></div>
    {record?.conflict && record.pending && <div className="pixel-editor-message" role="group" aria-label="Conflit entre appareils">
      <p>Un autre appareil a modifié ton avatar. Choisis la version à conserver.</p>
      <div className="pixel-conflict"><div><PixelAvatarImage avatar={record.conflict} label="Avatar du compte" />
        <button type="button" disabled={saving} onClick={() => void resolveConflict(false)}>Garder l’avatar du compte</button></div>
        <div><PixelAvatarImage avatar={record.pending.avatar} label="Mon dessin" />
          <button type="button" disabled={saving} onClick={() => void resolveConflict(true)}>Utiliser mon dessin</button></div></div>
    </div>}
    {continuation && <div className="pixel-editor-message" role="alert">
      <p>Enregistrer les modifications de l’avatar avant de quitter ?</p>
      <div><button type="button" onClick={() => setContinuation(null)}>Continuer</button>
        <button type="button" onClick={() => { discard(); setContinuation(null); guardRef.current = null; continuation(); }}>Abandonner</button>
        <button type="button" className="pixel-save" disabled={saving} onClick={() => void save(continuation)}>Enregistrer</button></div>
    </div>}
    {error && <p className="pixel-editor-error" role="alert">{error}</p>}
    {notice && <p className="pixel-editor-notice" role="status">{notice}</p>}
  </section>;
}
