const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
const defaultViewport = viewport?.content ?? "";
const edges = ["top", "right", "bottom", "left"] as const;
let home = false;
let nativeLayout: MessagePort | undefined;
let insetsReady = false;

window.addEventListener("message", (event) => {
  const port = event.ports?.[0];
  if (event.data !== "ficodutch:home-layout" || !port || event.source !== null) return;
  nativeLayout?.close();
  nativeLayout = port;
  insetsReady = false;
  port.onmessage = ({ data }) => {
    if (nativeLayout !== port || typeof data !== "string") return;
    const insets = data.split(",").map(Number);
    if (insets.length !== edges.length || insets.some((inset) => !Number.isFinite(inset) || inset < 0)) return;
    edges.forEach((edge, index) => document.documentElement.style.setProperty(`--native-safe-${edge}`, `${insets[index]}px`));
    if (insetsReady) return;
    insetsReady = true;
    port.postMessage(home ? "home" : "screen");
  };
});

export function updateHomeLayout(active: boolean) {
  home = active;
  if (viewport) viewport.content = active ? `${defaultViewport}, viewport-fit=cover` : defaultViewport;
  if (insetsReady) nativeLayout?.postMessage(active ? "home" : "screen");
}
