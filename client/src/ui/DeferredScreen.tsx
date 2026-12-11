import { Component, Suspense, type ReactNode } from "react";

class ScreenLoadBoundary extends Component<{ children: ReactNode; onBack?: () => void }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <main className="archive-screen account-loading">
      <p role="alert">Impossible de charger cet écran.</p>
      {this.props.onBack && <button type="button" onClick={this.props.onBack}>Accueil</button>}
      <button type="button" onClick={() => location.reload()}>Recharger</button>
    </main>;
  }
}

export default function DeferredScreen({ children, onBack }: { children: ReactNode; onBack?: () => void }) {
  return <ScreenLoadBoundary onBack={onBack}>
    <Suspense fallback={<main className="archive-screen account-loading"><p role="status">Chargement…</p></main>}>
      {children}
    </Suspense>
  </ScreenLoadBoundary>;
}
