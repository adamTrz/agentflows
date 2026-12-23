import DefaultTheme from "vitepress/theme";
import type { Theme } from "vitepress";
import Landing from "./Landing.vue";
import SetupBlock from "./SetupBlock.vue";
import "./style.css";

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component("Landing", Landing);
    app.component("SetupBlock", SetupBlock);
  },
} satisfies Theme;
