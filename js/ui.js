// Ionic overlays used by the sync page.
export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function present(tag, props) {
  const el = Object.assign(document.createElement(tag), props);
  document.body.appendChild(el);
  // Next tick: Ionic re-attaches an overlay removed during its own didDismiss.
  el.addEventListener("didDismiss", () => setTimeout(() => el.remove(), 0));
  el.present();
  return el;
}

export function toast(message, { color, duration = 2200, buttons } = {}) {
  return present("ion-toast", { message, duration, color, buttons, position: "top" });
}

// Resolves with the entered text, or null when cancelled.
export function prompt(header, { value = "", placeholder = "", confirm = "Save", validate } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const alert = present("ion-alert", {
      header,
      inputs: [{ name: "value", type: "text", value, placeholder, attributes: { autocapitalize: "sentences" } }],
      buttons: [
        { text: "Cancel", role: "cancel" },
        { text: confirm, handler: (data) => {
          const error = validate?.(data.value);
          if (error) { alert.message = error; return false; }
          result = data.value;
        } },
      ],
    });
    alert.addEventListener("didDismiss", () => resolve(result));
  });
}

export function confirmDialog(header, message, confirm = "Delete", { cancel = "Cancel", destructive = true } = {}) {
  return new Promise((resolve) => {
    let ok = false;
    const alert = present("ion-alert", {
      header,
      message,
      buttons: [
        { text: cancel, role: "cancel" },
        { text: confirm, role: destructive ? "destructive" : undefined, handler: () => (ok = true) },
      ],
    });
    alert.addEventListener("didDismiss", () => resolve(ok));
  });
}

// Plain text only: Ionic doesn't render HTML in alert messages.
export function infoDialog(header, message, button = "Got it") {
  return new Promise((resolve) => {
    const alert = present("ion-alert", { header, message, cssClass: "info-alert", buttons: [{ text: button, role: "cancel" }] });
    alert.addEventListener("didDismiss", () => resolve());
  });
}
