<script setup lang="ts">
// The setup block (#495): the paste prompt that has an agent set Flows up, and the Copilot app one-liner.
// Shown in the landing page's setup panel (SetupDock.vue) and on Getting started (<SetupBlock />).
// The prompt is the README's, word for word: test/setup-skill.test.ts fails when the two differ.
import { ref, computed, useId } from "vue";

const props = defineProps<{ compact?: boolean }>();

const PROMPT = `Help me set up agentflows in this repo. Ask before you install anything.
With my yes, run \`npm i -g agentflows-studio@latest\`, then read
\`$(npm root -g)/agentflows-studio/skills/set-up-agentflows/SKILL.md\` and follow it step by step.
I do every login myself; never ask for or read a token.`;

const tabs = [
  {
    id: "agent",
    label: "Paste into your agent",
    short: "Your agent",
    hint: "Claude Code, Copilot or Codex, in the repo you want flows in. It asks before it installs anything.",
    text: PROMPT,
    shell: false,
  },
  {
    id: "copilot",
    label: "Copilot app, by hand",
    short: "Copilot app",
    hint: "Installs the Copilot app canvas extension. Install agentflows first: npm i -g agentflows-studio.",
    text: 'sh "$(npm root -g)/agentflows-studio/extensions/copilot/install.sh"',
    shell: true,
  },
];

const uid = useId();
const active = ref(0);
const tab = computed(() => tabs[active.value]);
const code = ref<HTMLElement | null>(null);
const copyState = ref<"idle" | "copied" | "failed">("idle");
let timer: ReturnType<typeof setTimeout> | undefined;

function select(i: number, focus = false) {
  active.value = (i + tabs.length) % tabs.length;
  clearTimeout(timer);
  if (copyState.value === "failed") getSelection()?.removeAllRanges();
  copyState.value = "idle";
  if (focus) document.getElementById(`${uid}-tab-${tabs[active.value].id}`)?.focus();
}
function onTabKey(e: KeyboardEvent) {
  const moves: Record<string, number> = { ArrowRight: active.value + 1, ArrowLeft: active.value - 1, Home: 0, End: tabs.length - 1 };
  if (!(e.key in moves)) return;
  e.preventDefault();
  select(moves[e.key], true);
}
async function copy() {
  clearTimeout(timer);
  try {
    await navigator.clipboard.writeText(tab.value.text);
    copyState.value = "copied";
  } catch {
    // No clipboard access (an insecure origin, or the browser said no): select the text so a keypress copies it.
    if (code.value) getSelection()?.selectAllChildren(code.value);
    copyState.value = "failed";
  }
  timer = setTimeout(() => (copyState.value = "idle"), 2000);
}
</script>

<template>
  <div class="setup" :class="{ compact: props.compact }">
    <div class="bar">
      <div role="tablist" aria-label="Ways to set up Flows" class="tabs" @keydown="onTabKey">
        <button
          v-for="(t, i) in tabs"
          :key="t.id"
          role="tab"
          type="button"
          :id="`${uid}-tab-${t.id}`"
          :aria-controls="`${uid}-panel`"
          :aria-selected="active === i"
          :tabindex="active === i ? 0 : -1"
          :class="{ on: active === i }"
          @click="select(i)"
        >
          <span class="long">{{ t.label }}</span><span class="short">{{ t.short }}</span>
        </button>
      </div>
      <button type="button" class="copy" :aria-label="copyState === 'copied' ? `Copied: ${tab.label}` : `Copy: ${tab.label}`" @click="copy">
        {{ copyState === "copied" ? "Copied ✓" : copyState === "failed" ? "Selected: copy it" : "Copy" }}
      </button>
      <span class="sr-only" aria-live="polite">{{ copyState === "copied" ? "Copied" : copyState === "failed" ? "Couldn't copy. The text is selected." : "" }}</span>
    </div>
    <div role="tabpanel" :id="`${uid}-panel`" :aria-labelledby="`${uid}-tab-${tab.id}`">
      <pre class="body" :class="{ shell: tab.shell }"><code ref="code">{{ tab.text }}</code></pre>
      <p class="hint">{{ tab.hint }}</p>
    </div>
  </div>
</template>

<style scoped>
.setup { text-align: left; border: 1px solid var(--vp-c-divider); border-radius: 12px; background: var(--vp-c-bg-soft); overflow: hidden; margin: 16px 0; }
.bar { display: flex; align-items: center; gap: 4px; padding: 6px 6px 0; border-bottom: 1px solid var(--vp-c-divider); background: var(--vp-c-bg-alt); }
.tabs { display: flex; gap: 4px; min-width: 0; }
.tabs button { white-space: nowrap; font: 600 13px var(--vp-font-family-base); padding: 8px 12px; border-radius: 8px 8px 0 0; color: var(--vp-c-text-2); border-bottom: 2px solid transparent; }
.tabs button:hover { color: var(--vp-c-text-1); }
.tabs button.on { color: var(--vp-c-text-1); border-bottom-color: var(--vp-c-brand-1); }
.copy { margin-left: auto; margin-bottom: 6px; white-space: nowrap; font: 600 13px var(--vp-font-family-base); border-radius: 6px; border: 1px solid var(--vp-c-divider); background: var(--vp-c-bg); color: var(--vp-c-text-1); padding: 5px 12px; }
.copy:hover { border-color: var(--vp-c-brand-1); color: var(--vp-c-brand-1); }
button:focus-visible { outline: 2px solid var(--vp-c-brand-1); outline-offset: 2px; }
.body { margin: 0; padding: 16px 18px; font: 13.5px/1.65 var(--vp-font-family-mono); white-space: pre-wrap; overflow-wrap: anywhere; color: var(--vp-c-text-1); background: transparent; }
.body code { font: inherit; color: inherit; background: none; padding: 0; }
.body.shell code::before { content: "$ "; color: var(--vp-c-text-3); user-select: none; }
.short { display: none; }
.hint { margin: 0; padding: 0 18px 14px; font-size: 13px; line-height: 1.5; color: var(--vp-c-text-2); }
.compact { margin: 0; }
.compact .body { font-size: 12.5px; padding: 12px 14px; }
.compact .hint { padding: 0 14px 12px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
@media (max-width: 720px) {
  .tabs button { padding: 8px; }
  .long { display: none; }
  .short { display: inline; }
  .body { font-size: 12.5px; padding: 12px 14px; }
}
</style>
