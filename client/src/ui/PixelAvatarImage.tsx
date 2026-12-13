import { useMemo } from "react";
import { avatarSide, decodeAvatar, pixelPalette, type PixelAvatar } from "../../../shared/pixelAvatar";
import "./PixelAvatarImage.css";

const rendered = new Map<string, string>();

function pixelImage(avatar: PixelAvatar) {
  const key = `${avatar.palette}:${avatar.pixels}`;
  const cached = rendered.get(key);
  if (cached) {
    rendered.delete(key);
    rendered.set(key, cached);
    return cached;
  }
  const pixels = decodeAvatar(avatar.pixels, avatar.palette);
  if (!pixels) return;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = avatarSide;
  const context = canvas.getContext("2d");
  if (!context) return;
  pixels.forEach((value, index) => {
    context.fillStyle = pixelPalette[value][1];
    context.fillRect(index % avatarSide, Math.floor(index / avatarSide), 1, 1);
  });
  const image = canvas.toDataURL();
  rendered.set(key, image);
  if (rendered.size > 256) rendered.delete(rendered.keys().next().value!);
  return image;
}

export function PixelAvatarImage({ avatar, label = "" }: { avatar: PixelAvatar; label?: string }) {
  const src = useMemo(() => pixelImage(avatar), [avatar]);
  return src ? <img className="pixel-avatar-image" src={src} width={avatarSide} height={avatarSide} alt={label} /> : null;
}
