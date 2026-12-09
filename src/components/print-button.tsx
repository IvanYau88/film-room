"use client";

import { btnPrimary } from "./ui";

export function PrintButton() {
  return (
    <button type="button" className={`${btnPrimary} print:hidden`} onClick={() => window.print()}>
      Print
    </button>
  );
}
