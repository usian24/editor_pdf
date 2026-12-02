import type { RecoveryEntry } from "../ipc/pdfClient";

export type UnsavedCloseDecision = "save" | "discard" | "cancel";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatRecoveryTime(epochMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return "Hace unos segundos";
  if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    return `Hace ${mins} min`;
  }
  const d = new Date(epochMs);
  return d.toLocaleString("es-ES", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function confirmUnsavedCloseModal(opts: {
  title: string;
  message: string;
  files: string[];
  saveLabel: string;
  discardLabel: string;
}): Promise<UnsavedCloseDecision> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const listHtml = opts.files
      .map((f) => `<li>${escapeHtml(f)}</li>`)
      .join("");

    backdrop.innerHTML = `
      <div class="modal-card recovery-modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <span class="modal-warn-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
              <line x1="12" y1="9" x2="12" y2="13"/>
              <line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
            ${escapeHtml(opts.title)}
          </span>
        </div>
        <p class="modal-desc">${escapeHtml(opts.message)}</p>
        ${listHtml ? `<ul class="unsaved-file-list">${listHtml}</ul>` : ""}
        <div class="modal-actions modal-actions-spread">
          <button type="button" class="modal-btn modal-btn-danger" data-act="discard">${escapeHtml(opts.discardLabel)}</button>
          <div class="modal-actions-right">
            <button type="button" class="modal-btn modal-btn-ghost" data-act="cancel">Cancelar</button>
            <button type="button" class="modal-btn modal-btn-primary" data-act="save">${escapeHtml(opts.saveLabel)}</button>
          </div>
        </div>
      </div>
    `;

    const finish = (decision: UnsavedCloseDecision) => {
      window.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      resolve(decision);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish("cancel");
      }
    };
    window.addEventListener("keydown", onKey, true);

    backdrop.querySelector<HTMLButtonElement>('[data-act="save"]')!.addEventListener("click", () => finish("save"));
    backdrop.querySelector<HTMLButtonElement>('[data-act="discard"]')!.addEventListener("click", () => finish("discard"));
    backdrop.querySelector<HTMLButtonElement>('[data-act="cancel"]')!.addEventListener("click", () => finish("cancel"));
    backdrop.addEventListener("mousedown", (e) => {
      if (e.target === backdrop) finish("cancel");
    });

    document.body.appendChild(backdrop);
    backdrop.querySelector<HTMLButtonElement>('[data-act="save"]')?.focus();
  });
}

export function showCrashRecoveryModal(
  entries: RecoveryEntry[],
  callbacks: {
    onRecoverOne: (entry: RecoveryEntry) => Promise<void>;
    onRecoverAll: (entries: RecoveryEntry[]) => Promise<void>;
    onDiscardOne: (entry: RecoveryEntry) => Promise<void>;
    onDiscardAll: () => Promise<void>;
  }
): void {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";

  let remaining = [...entries];

  const render = () => {
    if (remaining.length === 0) {
      backdrop.remove();
      return;
    }

    backdrop.innerHTML = `
      <div class="modal-card recovery-modal recovery-modal-wide" role="dialog" aria-modal="true">
        <div class="modal-header">
          <span class="modal-warn-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10"/>
              <polyline points="12 6 12 12 16 14"/>
            </svg>
            Recuperación de documentos (cierre forzoso detectado)
          </span>
        </div>
        <p class="modal-desc">
          Scarlet PDF detectó que la sesión anterior se cerró de forma inesperada sin guardar. Se conservaron copias automáticas en la caché de recuperación (vigentes por 7 días).
        </p>
        <div class="recovery-list">
          ${remaining
            .map(
              (entry, i) => `
            <div class="recovery-item" data-idx="${i}">
              <div class="recovery-meta">
                <div class="recovery-name">${escapeHtml(entry.fileName)}</div>
                <div class="recovery-sub">${escapeHtml(entry.originalPath)} · ${entry.pageCount} pág. · ${escapeHtml(formatRecoveryTime(entry.updatedAtMs))}</div>
              </div>
              <div class="recovery-item-btns">
                <button type="button" class="modal-btn modal-btn-ghost" data-discard="${i}">Descartar</button>
                <button type="button" class="modal-btn modal-btn-primary" data-recover="${i}">Recuperar</button>
              </div>
            </div>
          `
            )
            .join("")}
        </div>
        <div class="modal-actions modal-actions-spread">
          <button type="button" class="modal-btn modal-btn-danger" data-act="discard-all">Descartar todo</button>
          <div class="modal-actions-right">
            <button type="button" class="modal-btn modal-btn-ghost" data-act="later">Más tarde</button>
            <button type="button" class="modal-btn modal-btn-primary" data-act="recover-all">Recuperar todo (${remaining.length})</button>
          </div>
        </div>
      </div>
    `;

    backdrop.querySelectorAll<HTMLButtonElement>("[data-recover]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.recover ?? -1);
        const entry = remaining[idx];
        if (!entry) return;
        btn.disabled = true;
        await callbacks.onRecoverOne(entry);
        remaining = remaining.filter((x) => x.recoveryId !== entry.recoveryId);
        render();
      });
    });

    backdrop.querySelectorAll<HTMLButtonElement>("[data-discard]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.discard ?? -1);
        const entry = remaining[idx];
        if (!entry) return;
        btn.disabled = true;
        await callbacks.onDiscardOne(entry);
        remaining = remaining.filter((x) => x.recoveryId !== entry.recoveryId);
        render();
      });
    });

    backdrop.querySelector<HTMLButtonElement>('[data-act="recover-all"]')?.addEventListener("click", async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      await callbacks.onRecoverAll(remaining);
      backdrop.remove();
    });

    backdrop.querySelector<HTMLButtonElement>('[data-act="discard-all"]')?.addEventListener("click", async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      await callbacks.onDiscardAll();
      backdrop.remove();
    });

    backdrop.querySelector<HTMLButtonElement>('[data-act="later"]')?.addEventListener("click", () => {
      backdrop.remove();
    });
  };

  render();
  document.body.appendChild(backdrop);
}
