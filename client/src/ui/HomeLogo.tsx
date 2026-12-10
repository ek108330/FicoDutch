import { GAME_CONFIG } from "../config/gameConfig";

const logoSource = "/noknokdutch-logo-transparent.png";

export default function HomeLogo({ entrance }: { entrance: boolean }) {
  return (
    <div className="brand-lockup">
      {entrance && (
        <svg className="brand-logo-filters" width="0" height="0" aria-hidden="true">
          <defs>
            <filter id="home-logo-felt" colorInterpolationFilters="sRGB">
              {/* Select strong reds by their red-to-green contrast to preserve the gold and white. */}
              <feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  8 -8 0 0 -4.25" result="redMask" />
              <feComponentTransfer in="SourceGraphic" result="feltRed">
                <feFuncR type="linear" slope="0.52" intercept="0.02" />
                <feFuncG type="linear" slope="0.60" intercept="0.13" />
                <feFuncB type="linear" slope="0.60" intercept="0.20" />
              </feComponentTransfer>
              <feComposite in="feltRed" in2="redMask" operator="in" />
              <feComposite in2="SourceGraphic" operator="atop" />
            </filter>
            <filter id="home-logo-ink" colorInterpolationFilters="sRGB">
              <feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 1.15 0 0 -.15" />
            </filter>
          </defs>
        </svg>
      )}
      <img className={entrance ? "home-logo-art" : undefined} src={logoSource} alt={GAME_CONFIG.name} width="864" height="335" />
      {entrance && <img className="home-logo-ink" src={logoSource} alt="" width="864" height="335" />}
      {!entrance && <sup className="brand-signature">by Kevin</sup>}
    </div>
  );
}
