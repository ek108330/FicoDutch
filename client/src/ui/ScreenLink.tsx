import type { ReactNode } from "react";

export default function Link({ path, navigate, children }: { path: string; navigate: (path: string) => void; children: ReactNode }) {
  return <a href={path} onClick={(event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(path);
  }}>{children}</a>;
}
