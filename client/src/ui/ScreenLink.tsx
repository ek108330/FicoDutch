import type { ComponentPropsWithoutRef } from "react";
import { profilePath } from "../network/accountApi";

type LinkProps = Omit<ComponentPropsWithoutRef<"a">, "href" | "onClick"> & { navigate: (path: string) => void };

export default function Link({ path, navigate, ...props }: LinkProps & { path: string }) {
  return <a {...props} href={path} onClick={(event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(path);
  }} />;
}

export function ProfileLink({ accountId, className, ...props }: LinkProps & { accountId: string }) {
  return <Link {...props} className={className ? `player-name-link ${className}` : "player-name-link"} path={profilePath(accountId)} />;
}
