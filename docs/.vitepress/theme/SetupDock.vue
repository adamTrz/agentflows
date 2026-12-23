<script setup lang="ts">
// The landing page's sticky setup pill (#495): bottom right, or a bottom sheet on phones. It opens a dialog with the
// setup block. Its × or "Don't show this again" hides the pill for good (localStorage) and leaves nothing behind;
// the hero's "Set up with your agent" button still opens the panel, through the agentflows:open-setup event.
import { ref, nextTick, onMounted, onBeforeUnmount, watch } from "vue";
import { withBase } from "vitepress";
import SetupBlock from "./SetupBlock.vue";

const KEY = "agentflows-setup-dock-dismissed";
const open = ref(false);
const dismissed = ref(true); // hidden until mounted, so neither the server render nor the first paint flashes the pill
const panel = ref<HTMLElement | null>(null);
let opener: HTMLElement | null = null;

function storedDismissed() {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
function setModal(on: boolean) {
  // The page behind the dialog: out of reach for Tab and screen readers, and not scrolling, while the panel is open.
  // Keys are heard on the document, so Esc still closes the panel after a click on its text moves focus to <body>.
  document.getElementById("app")?.toggleAttribute("inert", on);
  // Only the phone sheet locks scrolling: on a desktop, hiding the scrollbar would shift the page sideways.
  document.documentElement.style.overflow = on && matchMedia("(max-width: 720px)").matches ? "hidden" : "";
  if (on) document.addEventListener("keydown", onKey);
  else document.removeEventListener("keydown", onKey);
}

// On phones the pill floats over the end of the page: the footer makes room for it while it shows.
watch(dismissed, (hidden) => document.documentElement.classList.toggle("setup-pill-shown", !hidden));

onMounted(() => {
  dismissed.value = storedDismissed();
  window.addEventListener("agentflows:open-setup", show);
});
onBeforeUnmount(() => {
  document.documentElement.classList.remove("setup-pill-shown");
  window.removeEventListener("agentflows:open-setup", show);
  if (open.value) setModal(false);
});

async function show() {
  if (open.value) return;
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  open.value = true;
  setModal(true);
  await nextTick();
  panel.value?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus();
}
async function close() {
  open.value = false;
  setModal(false);
  await nextTick();
  // A pill opener re-renders once the panel closes, so look it up again. After "Don't show this again" there is no
  // pill, so focus goes to the hero button, without scrolling the page up to it.
  if (opener?.isConnected) opener.focus();
  else focusPillOrHero();
}
function dismiss() {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // Storage blocked: the pill still goes for this visit.
  }
  dismissed.value = true;
  // The pill goes with its own ✕, so focus moves to the hero button, which opens the same panel.
  if (open.value) close();
  else nextTick(focusPillOrHero);
}
function focusPillOrHero() {
  const pill = document.querySelector<HTMLElement>(".dock-open");
  if (pill) pill.focus();
  else document.querySelector<HTMLElement>("[data-setup-opener]")?.focus({ preventScroll: true });
}
function focusables() {
  const all = panel.value?.querySelectorAll<HTMLElement>('button, a[href], [tabindex]:not([tabindex="-1"])') ?? [];
  return [...all].filter((el) => el.tabIndex >= 0 && el.offsetParent !== null);
}
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.preventDefault();
    close();
    return;
  }
  if (e.key !== "Tab") return;
  const f = focusables();
  if (!f.length) return;
  const first = f[0];
  const last = f[f.length - 1];
  const inside = panel.value?.contains(document.activeElement);
  if (e.shiftKey && (document.activeElement === first || !inside)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
    e.preventDefault();
    first.focus();
  }
}
</script>

<template>
  <Teleport to="body">
    <template v-if="open">
      <div class="dock-scrim" @click="close"></div>
      <div ref="panel" class="dock-panel" role="dialog" aria-modal="true" aria-labelledby="dock-title">
        <div class="dock-grip" aria-hidden="true"></div>
        <div class="dock-head">
          <h2 id="dock-title">Set it up in your repo</h2>
          <button type="button" class="dock-x" aria-label="Close" @click="close">✕</button>
        </div>
        <div class="dock-scroll"><SetupBlock compact /></div>
        <div class="dock-foot">
          <a :href="withBase('/guide/getting-started')">All setup steps →</a>
          <button v-if="!dismissed" type="button" class="dock-hide" @click="dismiss">Don't show this again</button>
        </div>
      </div>
    </template>
    <div v-else-if="!dismissed" class="dock-pill">
      <button type="button" class="dock-open" aria-haspopup="dialog" @click="show"><span aria-hidden="true">›_</span> Set up in your repo</button>
      <button type="button" class="dock-dismiss" aria-label="Hide the setup button for good" @click="dismiss">✕</button>
    </div>
  </Teleport>
</template>

<style scoped>
.dock-pill { position: fixed; right: 24px; bottom: 24px; z-index: 30; display: flex; align-items: center; background: var(--vp-c-brand-3); border-radius: 999px; box-shadow: 0 10px 30px -10px rgba(0, 0, 0, 0.45); }
.dock-open { white-space: nowrap; color: #fff; font: 600 14px var(--vp-font-family-base); padding: 12px 6px 12px 18px; border-radius: 999px 0 0 999px; }
.dock-open span { font-family: var(--vp-font-family-mono); margin-right: 4px; opacity: 0.85; }
.dock-dismiss { color: rgba(255, 255, 255, 0.8); font-size: 12px; width: 32px; height: 32px; margin: 0 6px 0 4px; border-radius: 50%; }
.dock-dismiss:hover { background: rgba(255, 255, 255, 0.15); color: #fff; }
.dock-pill button:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
.dock-scrim { position: fixed; inset: 0; z-index: 100; background: transparent; }
.dock-panel { position: fixed; right: 24px; bottom: 24px; z-index: 101; width: min(560px, calc(100vw - 32px)); max-height: calc(100vh - 48px); background: var(--vp-c-bg); border: 1px solid var(--vp-c-divider); border-radius: 14px; padding: 12px; box-shadow: 0 24px 60px -20px rgba(0, 0, 0, 0.5); display: flex; flex-direction: column; }
.dock-grip { display: none; }
.dock-head { display: flex; justify-content: space-between; align-items: center; padding: 2px 4px 10px; }
.dock-head h2 { margin: 0; padding: 0; border: 0; font-size: 14px; font-weight: 700; line-height: 1.4; letter-spacing: 0; }
.dock-x { color: var(--vp-c-text-2); width: 28px; height: 28px; border-radius: 6px; }
.dock-x:hover { background: var(--vp-c-default-soft); }
.dock-scroll { overflow-y: auto; min-height: 0; }
.dock-foot { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 4px 2px; font-size: 13px; }
.dock-foot a { color: var(--vp-c-brand-1); font-weight: 600; text-decoration: none; }
.dock-foot a:hover { text-decoration: underline; }
.dock-hide { color: var(--vp-c-text-2); font-size: 12px; }
.dock-hide:hover { color: var(--vp-c-text-1); }
.dock-panel button:focus-visible, .dock-panel a:focus-visible { outline: 2px solid var(--vp-c-brand-1); outline-offset: 2px; }
@media (max-width: 720px) {
  .dock-pill { left: 50%; right: auto; transform: translateX(-50%); bottom: 16px; }
  .dock-scrim { background: rgba(0, 0, 0, 0.35); }
  .dock-panel { left: 0; right: 0; bottom: 0; width: auto; max-height: 75vh; border-radius: 16px 16px 0 0; border-bottom: 0; padding: 6px 12px calc(12px + env(safe-area-inset-bottom)); }
  .dock-grip { display: block; width: 36px; height: 4px; border-radius: 2px; background: var(--vp-c-divider); margin: 4px auto 8px; }
  .dock-head { padding-bottom: 6px; }
  .dock-foot { flex-wrap: wrap; gap: 4px 12px; font-size: 12.5px; }
}
@media (prefers-reduced-motion: no-preference) {
  .dock-panel { animation: dock-in 0.16s ease-out; }
  @keyframes dock-in { from { opacity: 0; transform: translateY(8px); } }
}
</style>

<style>
@media (max-width: 720px) {
  html.setup-pill-shown .VPFooter { padding-bottom: 88px; }
}
</style>
