import { type OAuthProvider } from "@kipivo/auth";

// Adapted from the @voidmix/ui AuthCard provider icons for the two supported providers.
export function ProviderGlyph({ id }: { id: OAuthProvider }) {
  if (id === "google") {
    return (
      <svg viewBox="0 0 18 18" width="15" height="15" aria-hidden="true" className="shrink-0">
        <path
          fill="currentColor"
          d="M9 7.36v3.48h4.84c-.21 1.12-.85 2.07-1.8 2.7v2.24h2.91c1.7-1.57 2.68-3.88 2.68-6.62 0-.64-.06-1.26-.17-1.8H9Z"
        />
        <path
          fill="currentColor"
          fillOpacity="0.72"
          d="M9 17.8c2.43 0 4.47-.8 5.96-2.18l-2.91-2.24c-.8.54-1.83.86-3.05.86-2.34 0-4.33-1.58-5.04-3.71H.95v2.31A9 9 0 0 0 9 17.8Z"
        />
        <path
          fill="currentColor"
          fillOpacity="0.52"
          d="M3.96 10.53a5.4 5.4 0 0 1 0-3.46V4.76H.95a9 9 0 0 0 0 8.08l3.01-2.31Z"
        />
        <path
          fill="currentColor"
          fillOpacity="0.86"
          d="M9 3.36c1.32 0 2.51.45 3.44 1.34l2.58-2.58C13.46.67 11.43-.2 9-.2A9 9 0 0 0 .95 4.76l3.01 2.31C4.67 4.94 6.66 3.36 9 3.36Z"
        />
      </svg>
    );
  }
  if (id === "github") {
    return (
      <svg viewBox="0 0 18 18" width="15" height="15" aria-hidden="true" className="shrink-0">
        <path
          fill="currentColor"
          fillRule="evenodd"
          clipRule="evenodd"
          d="M9 .75a8.25 8.25 0 0 0-2.61 16.08c.41.07.56-.18.56-.4v-1.4c-2.29.5-2.77-1.1-2.77-1.1-.38-.95-.91-1.2-.91-1.2-.75-.51.06-.5.06-.5.83.06 1.26.85 1.26.85.74 1.26 1.93.9 2.4.69.08-.53.29-.9.52-1.1-1.83-.21-3.75-.92-3.75-4.08 0-.9.32-1.64.85-2.22-.08-.21-.37-1.05.08-2.19 0 0 .7-.22 2.27.85a7.9 7.9 0 0 1 4.14 0c1.58-1.07 2.27-.85 2.27-.85.45 1.14.17 1.98.08 2.19.53.58.85 1.32.85 2.22 0 3.17-1.92 3.87-3.76 4.07.3.26.56.76.56 1.54v2.28c0 .22.15.48.57.4A8.25 8.25 0 0 0 9 .75Z"
        />
      </svg>
    );
  }
}
