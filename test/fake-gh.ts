// A stand-in for the `gh` CLI that keeps labels, issues and pull requests in the JSON file named by FAKE_GH_STATE.
// It fails any call whose -R is not FAKE_GH_REPO, so a call that would act on the wrong repo shows up in tests.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

type Item = { number: number; title: string; body: string; state: string; labels: string[]; headRefName?: string };
type State = { next: number; labels: string[]; issues: Item[]; prs: Item[]; calls: string[][] };

const file = process.env.FAKE_GH_STATE!;
const state: State = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { next: 1, labels: [], issues: [], prs: [], calls: [] };
const [kind, command, ...rest] = process.argv.slice(2);
state.calls.push([kind, command, ...rest]);
const flag = (name: string) => {
  const i = rest.indexOf(name);
  return i < 0 ? undefined : rest[i + 1];
};
if (flag("-R") !== process.env.FAKE_GH_REPO) {
  console.error(`fake gh: -R ${flag("-R")} is not ${process.env.FAKE_GH_REPO}`);
  process.exit(1);
}
const items = kind === "pr" ? state.prs : state.issues;

if (kind === "label" && command === "list") console.log(JSON.stringify(state.labels.map((name) => ({ name }))));
else if (kind === "label" && command === "create") state.labels.push(rest[0]);
else if (command === "list") {
  const wanted = flag("--state");
  const label = flag("--label");
  const shown = items.filter((i) => (wanted === "all" || i.state === wanted) && (!label || i.labels.includes(label)));
  console.log(JSON.stringify(shown.map(({ number, title, headRefName }) => ({ number, title, headRefName }))));
} else if (command === "create") {
  const item: Item = { number: state.next++, title: flag("--title")!, body: flag("--body")!, state: "open", labels: [], headRefName: flag("--head") };
  items.push(item);
  console.log(`https://github.invalid/${flag("-R")}/${kind === "pr" ? "pull" : "issues"}/${item.number}`);
} else if (command === "close") items.find((i) => i.number === Number(rest[0]))!.state = "closed";
else process.exit(1);
writeFileSync(file, JSON.stringify(state, null, 2));
