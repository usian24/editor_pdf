import { open } from "@tauri-apps/plugin-dialog";
import { readImageDataUrl } from "../ipc/pdfClient";
import { icons } from "../ui/icons";

export const ALL_IMAGE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "jpe",
  "jfif",
  "webp",
  "bmp",
  "dib",
  "gif",
  "tif",
  "tiff",
  "ico",
  "cur",
  "tga",
  "qoi",
  "pnm",
  "pbm",
  "pgm",
  "ppm",
  "pam",
  "dds",
  "hdr",
  "exr",
  "svg",
  "svgz",
  "avif",
  "apng",
];

export async function rasterizeDataUrlToPngBytes(dataUrl: string): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const w = Math.max(1, img.naturalWidth || 640);
      const h = Math.max(1, img.naturalHeight || 480);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas no disponible"));
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error("No se pudo rasterizar la imagen"));
          return;
        }
        void blob.arrayBuffer().then((buf) => resolve(Array.from(new Uint8Array(buf))));
      }, "image/png");
    };
    img.onerror = () => reject(new Error("No se pudo decodificar la imagen"));
    img.src = dataUrl;
  });
}

export interface SignatureModalResult {
  imageBytes?: number[];
  filePath?: string;
  removeWhiteBg: boolean;
}

export function openSignaturePadModal(
  onSubmit: (result: SignatureModalResult) => Promise<void>
): void {
  document.querySelector(".modal-backdrop")?.remove();

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";

  const card = document.createElement("div");
  card.className = "modal-card";

  const header = document.createElement("div");
  header.className = "modal-header";
  header.innerHTML = `<span style="display:inline-flex;align-items:center;gap:8px;">${icons.signature(16)} Dibujar o cargar firma</span>`;
  const closeBtn = document.createElement("button");
  closeBtn.className = "btn icon-only";
  closeBtn.innerHTML = icons.closeX(14);
  closeBtn.addEventListener("click", () => backdrop.remove());
  header.appendChild(closeBtn);
  card.appendChild(header);

  let selectedPath: string | null = null;
  let hasDrawnStroke = false;
  let inkColor = "#111827";

  const canvas = document.createElement("canvas");
  canvas.className = "signature-canvas";
  canvas.width = 760;
  canvas.height = 240;

  const ctx = canvas.getContext("2d")!;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 4;

  let drawing = false;
  const getPos = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height,
    };
  };

  canvas.addEventListener("pointerdown", (e) => {
    drawing = true;
    selectedPath = null;
    canvas.setPointerCapture(e.pointerId);
    const p = getPos(e);
    ctx.strokeStyle = inkColor;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drawing) return;
    hasDrawnStroke = true;
    const p = getPos(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  });
  canvas.addEventListener("pointerup", () => {
    drawing = false;
  });
  card.appendChild(canvas);

  const controlsRow = document.createElement("div");
  controlsRow.className = "modal-row";

  const inkSelect = document.createElement("select");
  inkSelect.className = "ribbon-select";
  inkSelect.innerHTML = `
    <option value="#111827">Tinta negra</option>
    <option value="#1d4ed8">Tinta azul</option>
    <option value="#c81e32">Tinta escarlata</option>
  `;
  inkSelect.addEventListener("change", () => {
    inkColor = inkSelect.value;
  });

  const clearBtn = document.createElement("button");
  clearBtn.className = "btn";
  clearBtn.textContent = "Limpiar";
  clearBtn.addEventListener("click", () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    selectedPath = null;
    hasDrawnStroke = false;
  });

  const pickSigBtn = document.createElement("button");
  pickSigBtn.className = "btn";
  pickSigBtn.innerHTML = `${icons.open(14)} Cargar imagen de firma`;
  pickSigBtn.addEventListener("click", () => {
    void open({
      multiple: false,
      title: "Seleccionar imagen de firma",
      filters: [
        { name: "Imágenes", extensions: ALL_IMAGE_EXTENSIONS },
        { name: "Todos los archivos", extensions: ["*"] },
      ],
    }).then((picked) => {
      if (!picked || Array.isArray(picked)) return;
      selectedPath = picked;
      void readImageDataUrl(picked)
        .then((url) => {
          const img = new Image();
          img.onload = () => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            const scale = Math.min(canvas.width / img.width, canvas.height / img.height);
            const w = img.width * scale;
            const h = img.height * scale;
            ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
          };
          img.src = url;
        })
        .catch(() => undefined);
    });
  });

  const bgLabel = document.createElement("label");
  bgLabel.style.display = "inline-flex";
  bgLabel.style.alignItems = "center";
  bgLabel.style.gap = "6px";
  const bgCheck = document.createElement("input");
  bgCheck.type = "checkbox";
  bgCheck.checked = true;
  bgLabel.append(bgCheck, document.createTextNode("Quitar fondo blanco"));

  controlsRow.append(inkSelect, clearBtn, pickSigBtn, bgLabel);

  const actions = document.createElement("div");
  actions.className = "modal-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = "Cancelar";
  cancelBtn.addEventListener("click", () => backdrop.remove());

  const insertBtn = document.createElement("button");
  insertBtn.className = "btn primary";
  insertBtn.textContent = "Insertar firma";
  insertBtn.addEventListener("click", () => {
    if (selectedPath) {
      insertBtn.disabled = true;
      void onSubmit({
        filePath: selectedPath,
        removeWhiteBg: bgCheck.checked,
      }).finally(() => backdrop.remove());
      return;
    }
    if (hasDrawnStroke) {
      insertBtn.disabled = true;
      canvas.toBlob((blob) => {
        if (!blob) {
          backdrop.remove();
          return;
        }
        void blob
          .arrayBuffer()
          .then((buf) =>
            onSubmit({
              imageBytes: Array.from(new Uint8Array(buf)),
              removeWhiteBg: false,
            })
          )
          .finally(() => backdrop.remove());
      }, "image/png");
      return;
    }
    insertBtn.textContent = "Dibuja o carga una firma primero";
  });

  actions.append(cancelBtn, insertBtn);
  card.append(controlsRow, actions);
  backdrop.appendChild(card);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) backdrop.remove();
  });
  document.body.appendChild(backdrop);
}
