import type { ReactNode } from "react";
import type { ShownError } from "./request-error.ts";

/**
 * A failed load or request: `children` (what couldn't happen, if the caller says it) and the plain message up front,
 * and the raw browser or server text behind a Details toggle (#259).
 */
export function ErrorNote({ error, className = "error", alert, children }: { error: ShownError; className?: string; alert?: boolean; children?: ReactNode }) {
  return (
    <div className={className} role={alert ? "alert" : undefined}>
      <span>
        {children}
        {children ? " " : ""}
        {error.message}
      </span>
      {error.detail && (
        <details>
          <summary>Details</summary>
          <code>{error.detail}</code>
        </details>
      )}
    </div>
  );
}
